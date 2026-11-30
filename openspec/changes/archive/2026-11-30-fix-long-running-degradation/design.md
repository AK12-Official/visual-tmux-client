# Design

## Context

See `proposal.md` for the problem statement and root causes verified via sandbox simulations.

Key architectural constraints in the current codebase:
- **Frontend (`hub/web/src/`)**: Vue 3 SPA embedded in the Go binary and also hosted in the Wails desktop webview (WKWebView/WebKitGTK). Terminal emulation uses `@xterm/xterm` 6.x with the DOM renderer (intentionally not WebGL, to preserve system CJK font fallback) and `scrollback: 5000`. The spec requires sidebar activity highlights for background sessions and instant switching among recently used sessions.
- **Backend (`hub/internal/`)**: Go hub managing local tmux PTYs and remote SSH connections (`golang.org/x/crypto/ssh`). Each remote host has a `hostConnPool` with `DefaultMaxConnections = 16`, one shared control SSH connection (with 15s keepalive), and dedicated SSH connections for terminals and SFTP. Local and remote attachments share `terminal.Attachment` + `terminal.OutputQueue`.
- **Editor (`hub/web/src/components/files/`)**: CodeMirror 6 (`EditorView`) mounted per open tab via `v-show` to preserve per-tab undo stacks.

## Goals / Non-Goals

**Goals:**
- Keep frontend memory, DOM node count, listener count, and open WebSockets strictly bounded over multi-day usage.
- Prevent noisy background terminals from stalling foreground terminal rendering/typing while keeping sidebar activity highlights working.
- Eliminate the remote SSH terminal `p.mu` teardown deadlock, add keepalive detection to dedicated terminal SSH connections, and close the `dialTransport` vs `Invalidate`/`Close` leak races.
- Eliminate ~90–100ms periodic backpressure stalls in `Attachment.outputPump`.
- Eliminate per-keystroke full-document `doc.toString()` serialization in `CodeEditor.vue` and O(N²·P) render overhead in `SessionList.vue`, plus prevent overlapping/hidden-tab session polls.

**Non-Goals:**
- Replacing xterm.js's DOM renderer with WebGL (would break CJK fallback on WebKitGTK/WKWebView).
- Redesigning the wire protocol or introducing a remote VTC agent on SSH hosts.
- Implementing a shared persistent SFTP connection pool or caching `tmux show-options` (tracked as separate follow-up optimizations outside this change's P0+P1 scope).

## Decisions

### 1. Replace `<KeepAlive>` with an Explicit Bounded LRU Panel Pool (`App.vue`, `TerminalView.vue`, `terminal.ts`)
- **Decision**: Replace `<KeepAlive><TerminalView :key="selectedPanelId" ... /></KeepAlive>` with an explicit reactive `openPanels` array capped at `MAX_OPEN_PANELS = 8` (LRU-ordered by most recent selection), rendered via `v-for="panel in openPanels" :key="panel.id"` and toggled with `v-show="panel.id === selectedPanelId"` plus an `:active="panel.id === selectedPanelId"` prop.
- **Rationale**:
  - Vue's `<KeepAlive>` has no API to evict a specific key on `dropPanel()` (`include` only matches component names, not `:key`). Adding `:max="8"` alone would still retain up to 7 dead/retired instances and would not immediately unmount killed panels or clean up `onLocaleChange` listeners.
  - With an explicit `openPanels` array + `v-show`, removing a panel on `dropPanel()`, host removal, `connectionRevision` change, or LRU eviction **immediately unmounts** `TerminalView`, guaranteeing `onBeforeUnmount` runs (`unbindLocale()`, `session.dispose()`, DOM removal).
  - Because `v-show` keeps mounted panels reactive, renaming a session simply updates `panel.session = newName` without stale frozen KeepAlive props.
  - A cap of 8 panels stays safely below the per-host SSH `DefaultMaxConnections = 16` ceiling even when all 8 panels target the same remote host, leaving headroom for the control connection and SFTP requests.
- **Background render throttling**:
  - Pass `:active` into `TerminalView` → `TerminalSession.setActive(active: boolean)`.
  - When `active === false`, `ws.onmessage` still calls `fireActivity()` (preserving sidebar activity highlights), but buffers incoming binary chunks into a bounded per-session pending queue (e.g., max 256 KiB, dropping oldest whole chunks if exceeded) instead of calling `term.write()` on every frame.
  - When `active` transitions `false → true`, `TerminalSession` flushes buffered chunks (if any) in one batch or triggers a `refit()` + `sendResize()` repaint if overflow occurred, then `focus()`.
- **Alternatives considered**:
  - `<KeepAlive :max="8">` alone: rejected because killed panels remain trapped in KeepAlive's internal cache until 8 new panels displace them, and hidden panels still execute synchronous DOM writes on every frame.
  - Disconnecting immediately on switch: rejected because it breaks `Session activity indication` for background sessions and adds attach latency on every tab switch.

### 2. Lock-Free Transport Close & Keepalive for `RemoteProcess` + Race-Free `ConnectionManager` (`host/remote_terminal.go`, `host/connection.go`)
- **Decision**:
  - **Eliminate `RemoteProcess.mu` deadlock**: `stdin`, `session`, and `conn` are immutable after `NewProcess` constructs `RemoteProcess`. Guard only the `closed` state transition (via `atomic.Bool` or `sync.Once`) in `Close()`/`Detach()`, and remove `p.mu.Lock()` around blocking `p.stdin.Write(b)` and `p.session.WindowChange(rows, cols)`. `Close()` can then close `p.stdin`, `p.session`, and `p.conn` immediately at any time, which unblocks any concurrent `Write`/`Resize`/`Read` inside `golang.org/x/crypto/ssh`.
  - **Dedicated terminal SSH keepalive**: Start a lightweight keepalive loop (reusing `ConnectionManager.cfg.KeepaliveInterval` and `keepaliveTimeout`) on dedicated `"terminal"` connections in `dialDedicated` (stopped when `managed.Close()` runs). If a keepalive probe fails or times out, close `managed`, causing `outputPump` to see EOF/error, notify the client of transport failure, and release the semaphore slot.
  - **Fix `dialTransport` vs `Invalidate`/`Close` races**:
    1. In `createControlConnection`: hold `pool.mu` when checking `pool.revoked.Load()` and `m.closed` *after* `dialTransport` returns; if revoked/closed, immediately `client.Close()` and `releaseSem()` without storing `controlClient` or starting `keepaliveLoop`.
    2. In `dialDedicated`: pass the already-acquired `pool` from `dialTransport` instead of calling `m.getPool()` a second time (preventing pool resurrection after `Invalidate`/`Close`). Assign `managed.onClose` *before* inserting `managed` into `pool.dedicated` (and verify `!pool.revoked.Load()` while holding `pool.mu` before insertion; if revoked, close `client` and call `releaseSem()` immediately).
- **Alternatives considered**:
  - Per-write deadlines on SSH channels: `ssh.Channel` does not support per-call `SetWriteDeadline`; closing the underlying `net.Conn` via `p.conn.Close()` is the standard Go `x/crypto/ssh` mechanism to unblock stalled writes.

### 3. Event-Driven Backpressure Wakeup (`terminal/queue.go`, `terminal/attachment.go`)
- **Decision**:
  - Add a `WaitReadable(ctx context.Context) bool` method on `OutputQueue` (or reuse `q.cond` with a context-cancel watcher / `Broadcast()` on `Close*` and when `q.paused` transitions `true → false` in `Pop()`).
  - Specifically: in `OutputQueue.Pop()`, when `q.paused && q.bytes < q.lowWater`, set `q.paused = false` and call `q.cond.Broadcast()`.
  - In `Attachment.outputPump()`, replace the `time.NewTimer(BackpressurePollInterval)` loop with a blocking wait on `OutputQueue.WaitUntilReadable()` (which exits immediately when `q.paused` clears, `q.closed` becomes true, or `a.cancel()` closes the queue via `CloseAbnormal()`).
- **Rationale**: Eliminates all 100ms timer allocations and ~94ms stall spikes under high throughput while keeping exact high-water (1 MiB) / low-water (128 KiB) hysteresis semantics.

### 4. Incremental Dirty Tracking in `CodeEditor.vue` & O(N) `SessionList` / Safe Polling (`CodeEditor.vue`, `FileManagerOverlay.vue`, `SessionList.vue`, `App.vue`)
- **Decision**:
  - **CodeEditor**: Stop emitting full `doc.toString()` on every keystroke. Instead:
    - Expose `getContent(): string` and `markSaved(savedText: string)` (or track `cleanGeneration` / `docChanged` against the baseline revision) on `CodeEditor.vue`, emitting a lightweight `dirty-change(boolean)` event on transactions.
    - When undo brings the document back to the saved state, compare `state.doc.length === saved.length` first (O(1) fast-path reject on every normal edit) and only compare content (or track CodeMirror history depth / baseline `Text` object via `state.doc.eq(savedDoc)`) when lengths match! Note: CodeMirror's `Text.eq(other: Text)` is native and avoids allocating a flattened string!
    - Read `editorRef.getContent()` only on explicit Save / conflict check.
  - **SessionList `canMove`**: Replace per-row `canMove(s.name, delta)` filtering with a single `computed` map `moveEligibility` built in one O(N) pass using a `Set` for `pinned`, making template lookups O(1).
  - **Polling**: Guard `refresh()` against overlapping in-flight requests (e.g. `refreshInFlight` flag or `setTimeout` rescheduling after completion rather than `setInterval`), and pause polling on `document.visibilitychange` when `document.hidden === true`, triggering an immediate refresh when visible again.

## Risks / Trade-offs

- **[Background terminal ring-buffer overflow]** → If a background session emits >256 KiB while hidden, older buffered chunks are dropped; on re-activation, `TerminalSession` triggers a viewport resize/repaint (`sendResize` or `refit`) so tmux redraws the current screen cleanly without corruption.
- **[LRU eviction disconnects oldest background session]** → With `MAX_OPEN_PANELS = 8`, a 9th visited session evicts the least-recently-used background panel. Its tmux session stays alive on the server, and clicking it again re-attaches seamlessly. (If a user relies on >8 simultaneous background activity highlights, the cap can later be exposed in `web` config without architectural changes.)
- **[Dedicated terminal SSH keepalive on flaky links]** → Reuses the existing `Hosts.KeepaliveInterval` (default 15s) and `keepaliveTimeout` (5s), matching the control connection's tolerance so healthy sessions are unaffected while dead sessions are reaped within ~20s instead of leaking forever.
- **[CodeEditor external content reload]** → External reloads (e.g., "Reload from disk" after conflict) pass a revision/content update prop to `CodeEditor`, which replaces the `EditorView` doc and updates `savedDoc = view.state.doc` in one transaction without triggering spurious dirty flags.
