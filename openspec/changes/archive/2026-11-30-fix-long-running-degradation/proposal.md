# Proposal

## Why

Prolonged use of Visual Tmux Client (hours or days across multiple sessions, hosts, and edited files) causes progressive UI sluggishness, memory growth, periodic terminal output stalls, and eventual SSH host freezes. Code inspection and sandbox simulations traced this degradation to three compounding root causes: unbounded frontend `<KeepAlive>` terminal retention and background DOM rendering, a mutex deadlock and connection-pool leak in remote SSH terminal management, and hot-path inefficiencies in backend output backpressure, CodeMirror keystroke handling, and session-list polling/rendering.

## What Changes

- **P0 — Bounded Frontend Terminal Panel Lifecycle & Background Rendering Governance (`web-session-manager`)**:
  - Replace unbounded `<KeepAlive>` caching of `TerminalView` with a bounded LRU active panel pool (default max 8 live panels) where killed, pruned, or evicted panels unmount immediately so DOM trees, xterm instances, WebSockets, and `onLocaleChange` listeners are released without leaking.
  - Ensure background (hidden) mounted panels continue reporting activity highlights without starving the active foreground terminal's main thread (deferring/coalescing hidden terminal writes until activation or bounded catch-up).
  - Clean up panel/activity/connection state completely on host removal and `connectionRevision` changes, and prune stale panels across host switches so dead connections do not linger.
- **P0 — Deadlock-Free Remote SSH Terminal Lifecycle & Race-Free Connection Pool (`host-management`)**:
  - Remove blocking SSH I/O (`stdin.Write`, `WindowChange`) from under `RemoteProcess.mu` so `Detach()` / `Close()` can always close the underlying transport immediately and unblock stalled writes without deadlocking.
  - Add SSH keepalive monitoring to dedicated remote terminal connections (reusing `Hosts.KeepaliveInterval`) so half-open TCP connections after sleep, Wi-Fi switches, or NAT timeouts are detected and released instead of leaking goroutines and exhausting the per-host 16-connection semaphore.
  - Fix races between `dialTransport` and `ConnectionManager.Invalidate` / `Close` in `createControlConnection` and `dialDedicated` so revoked pools never leak orphaned SSH clients, keepalive goroutines, or semaphore slots.
- **P1 — Event-Driven Backpressure, Responsive Large-File Editing & Efficient Session Polling/Rendering (`session-hub`, `file-manager`, `web-session-manager`)**:
  - Replace the 100ms timer polling loop in `Attachment.outputPump` with condition-variable wakeup from `OutputQueue.Pop()` when queued bytes drain below the low-water mark, eliminating ~90–100ms periodic stutter spikes under high terminal throughput.
  - Eliminate double full-document `doc.toString()` serialization and repeated full-string dirty comparisons on every keystroke in `CodeEditor.vue` / `FileManagerOverlay.vue` by tracking dirty state incrementally and reading full document text only when saving or comparing on demand.
  - Precompute manual-mode move eligibility (`canMove`) in `SessionList.vue` in O(N) instead of O(N²·P) per render, and prevent overlapping `setInterval` session polls and unnecessary background polling when `document.hidden` is true.

## Capabilities

### New Capabilities

None.

### Modified Capabilities

- `web-session-manager`: Add bounded live terminal panel lifecycle (immediate unmount of retired panels, LRU eviction, background render throttling with preserved activity highlights, complete host-change/removal cleanup) and non-overlapping, visibility-aware session polling.
- `host-management`: Require non-deadlocking remote terminal teardown under stalled I/O, keepalive detection for dedicated SSH terminal transports, and race-free cleanup when connections are invalidated during dial.
- `session-hub`: Require event-driven resume from terminal output backpressure without periodic polling stalls.
- `file-manager`: Require incremental keystroke dirty tracking in the browser code editor without full-document serialization on every keystroke, while preserving undo history and conflict semantics.

## Impact

- **Frontend (`hub/web/src/`)**: `App.vue`, `terminal.ts`, `components/TerminalView.vue`, `components/SessionList.vue`, `components/files/CodeEditor.vue`, `components/files/FileManagerOverlay.vue`, and associated DOM/unit tests.
- **Backend (`hub/internal/`)**: `host/remote_terminal.go`, `host/connection.go`, `terminal/queue.go`, `terminal/attachment.go`, and associated unit/concurrency tests.
- **External APIs / Config**: No breaking wire protocol or configuration schema changes; existing `Hosts.KeepaliveInterval` and terminal watermarks are reused.
