# Tasks

## 1. P0 Frontend: Bounded Terminal Panel Pool & Background Render Throttling

- [x] 1.1 Replace `<KeepAlive>` in `hub/web/src/App.vue` with a bounded LRU `openPanels` array (`MAX_OPEN_PANELS = 8`) rendered via `v-for` + `v-show`, ensuring `dropPanel()`, host removal (`handleActiveHostRemoved`), `connectionRevision` change, and LRU eviction immediately remove and unmount `TerminalView` instances, and update `onRename` to mutate the mounted panel entry in place; verify with a DOM test that 50+ create/kill cycles leave 0 retained `TerminalView` instances and 0 leaked `onLocaleChange` listeners.
- [x] 1.2 Add `:active` prop handling in `hub/web/src/components/TerminalView.vue` and `setActive(active: boolean)` in `hub/web/src/terminal.ts` so background terminals keep firing `onActivity()` while buffering incoming binary frames into a bounded ring queue (256 KiB cap) instead of invoking `term.write()` immediately, flushing (or triggering a resize repaint on overflow) + `refit()` + `focus()` on re-activation; verify with unit tests in `hub/web/src/terminal.test.ts` covering background buffering, overflow repaint, and preserved activity highlights.
- [x] 1.3 Prune permanently ended panels on inactive hosts and clean up `cachedSessionsByHost`, `panelIds`, `connStates`, `activity`, and `activityTimers` when a host is removed or its `connectionRevision` changes; verify with DOM tests in `hub/web/src/workspaceGuards.dom.test.ts` that host deletion, revision change, and cross-host session exit leave no orphaned panels or sockets.

## 2. P0 Backend: Deadlock-Free Remote SSH Terminal & Race-Free Connection Pool

- [x] 2.1 Remove `p.mu.Lock()` around blocking SSH network calls (`p.stdin.Write`, `p.session.WindowChange`) in `hub/internal/host/remote_terminal.go`, guarding `Close()`/`Detach()` with atomic/once state so teardown closes `p.stdin`, `p.session`, and `p.conn` immediately even while `Write` or `Resize` is blocked; verify with a Go test in `hub/internal/host/remote_terminal_test.go` that `Detach()` completes promptly while `Write()` is stalled and unblocks the writer with zero leaked goroutines.
- [x] 2.2 Add SSH keepalive monitoring (`@keepalive@openssh.com` using `ConnectionManager.cfg.KeepaliveInterval` and `keepaliveTimeout`) to dedicated `"terminal"` connections in `hub/internal/host/connection.go`, stopped cleanly when `ManagedConn.Close()` runs; verify with a Go test in `hub/internal/host/connection_test.go` that an unresponsive dedicated terminal SSH transport is closed on keepalive timeout and releases its semaphore slot.
- [x] 2.3 Fix `dialTransport` vs `Invalidate`/`Close` races in `createControlConnection` and `dialDedicated` (`hub/internal/host/connection.go`) by checking `pool.revoked` / `m.closed` under `pool.mu` after dial completion, passing the acquired `pool` directly without re-calling `getPool`, and installing `managed.onClose` before inserting into `pool.dedicated`; verify with concurrent `-race` tests in `hub/internal/host/connection_test.go` showing zero leaked SSH clients, keepalive goroutines, or semaphore slots.

## 3. P1 Backend: Event-Driven Terminal Output Backpressure

- [x] 3.1 Add condition-variable wakeup on `OutputQueue` in `hub/internal/terminal/queue.go` (`WaitReadable()` + `cond.Broadcast()` when `Pop()` drops `bytes` below `lowWater` or on `Close*`) and replace the `time.NewTimer(BackpressurePollInterval)` polling loop in `hub/internal/terminal/attachment.go` (`outputPump`) with `WaitReadable()`; verify with Go tests in `hub/internal/terminal/terminal_test.go` confirming high/low watermark hysteresis, clean cancellation/shutdown, and absence of periodic 100ms stall spikes under sustained throughput.

## 4. P1 Frontend: Incremental CodeEditor Dirty Tracking, O(N) SessionList & Safe Polling

- [x] 4.1 Refactor `hub/web/src/components/files/CodeEditor.vue` and `hub/web/src/components/files/FileManagerOverlay.vue` to track dirty state incrementally (comparing `state.doc` against the saved `Text` snapshot via `doc.length` fast-path + `doc.eq()` instead of emitting/watching `doc.toString()` on every keystroke) and read `getContent()` on demand when saving; verify with existing and new DOM tests in `CodeEditor.dom.test.ts`, `codeEditorUndo.real.dom.test.ts`, and `FileManagerOverlay.dom.test.ts` (including undo-back-to-clean and external reload/conflict flows).
- [x] 4.2 Precompute manual-mode move eligibility (`canMove`) in `hub/web/src/components/SessionList.vue` in a single O(N) `computed` map using a `Set` for pinned session names; verify existing `SessionList` ordering/pinning tests pass and manual reordering behavior is unchanged.
- [x] 4.3 Replace overlapping `setInterval` session polling in `hub/web/src/App.vue` with a non-overlapping scheduled poll (`refreshInFlight` / reschedule-after-completion) that pauses while `document.hidden` is true and refreshes immediately on `visibilitychange` when visible; verify with DOM tests covering slow in-flight polls and visibility transitions.

## 5. Cross-Cutting Verification

- [x] 5.1 Run full frontend validation (`npm --prefix hub/web test` and `npm --prefix hub/web run build`) and verify all tests and TypeScript/Vite builds succeed.
- [x] 5.2 Run Go backend tests with race detection (`cd hub && go test -race ./internal/terminal/... ./internal/host/...`) respecting `AGENTS.md` tmux isolation rules, and verify all suites pass cleanly.
