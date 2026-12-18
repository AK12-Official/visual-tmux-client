# Tasks

## 1. Unified Shift+Drag Selection & Guide Updates

- [x] 1.1 Set `macOptionClickForcesSelection: false` in `hub/web/src/terminal.ts` and adapt terminal selection forcing so `Shift+mousedown` (primary button) forces local selection uniformly on macOS and Linux while `Option`-drag does not force local selection; verify with `npm test` in `hub/web` covering both macOS and Linux selection behavior.
- [x] 1.2 Update `hub/web/public/tmux-guide.en.md` and `hub/web/public/tmux-guide.zh-CN.md` (and any relevant `i18n` copy if needed) to document `Shift`-drag selection uniformly across macOS and Linux; verify `npm run build` in `hub/web` embeds updated assets cleanly.

## 2. Cross-Host Clipboard Sync (tmux `set-clipboard on` + OSC 52)

- [x] 2.1 Add `{"-s", "set-clipboard", "on"}` to `globalOptions` in `hub/internal/tmux/client.go` with check-before-set idempotency and graceful handling when unsupported; verify with `go test ./internal/tmux/...` in `hub`.
- [x] 2.2 Ensure `set-clipboard on` (and `mouse on` parity where missing) on remote SSH tmux servers during remote attachment/session setup in `hub/internal/host/` without causing spurious repaints or failing on older tmux versions; verify with `go test ./internal/host/...` in `hub`.
- [x] 2.3 Register an OSC 52 parser handler in `hub/web/src/terminal.ts` that decodes bounded UTF-8 clipboard write payloads (`Pc;Pd`), ignores read queries (`?`) and oversized payloads, writes to the OS clipboard via `copyText`, and surfaces failure warnings via `hooks.onNotice`; verify with unit tests in `hub/web/src/terminal.test.ts` (`npm test` in `hub/web`).

## 3. macOS Chinese IME Punctuation Commitment

- [x] 3.1 Capture the real macOS `WKWebView` Chinese IME DOM event trace (`keydown`, `keypress`, `compositionstart`, `compositionupdate`, `compositionend`, `input`, and `textarea.value`) for punctuation `(`, `)`, `:`, `"` and CJK composition, and record the root-cause findings before editing input handling.
- [x] 3.2 Implement single-press punctuation handling for macOS Chinese IME in `hub/web/src/terminal.ts` without breaking CJK composition or duplicating characters; verify with unit/DOM tests in `hub/web/src/terminal.test.ts` (`npm test` in `hub/web`) and manual/probe verification on macOS desktop `WKWebView`.

## 4. Local Clipboard Image Paste to Local & Remote Terminals

- [x] 4.1 Add an authenticated, host-scoped terminal image staging endpoint (`POST /api/hosts/{id}/terminal-paste-image`) in `hub/internal/transport/http/` backed by local temp staging (`0600`) and remote SFTP staging (`hub/internal/host/`, `0600`) with strict image media-type validation and size limits; verify with Go HTTP and host staging tests (`go test ./internal/transport/http/... ./internal/host/...`).
- [x] 4.2 Add a desktop native clipboard-image bridge endpoint (`/api/desktop/clipboard-image`) in `hub/cmd/visual-tmux-desktop/` (macOS `NSPasteboard` / Linux clipboard) for cases where WebView `ClipboardEvent` omits image data; verify with desktop bridge unit/build checks (`go test ./internal/desktop/... ./cmd/visual-tmux-desktop/...`).
- [x] 4.3 Intercept terminal system paste (`Cmd+V` / `Ctrl+Shift+V` / menu paste) and image drag-and-drop in `hub/web/src/terminal.ts` (keeping `Ctrl+V` untouched as `0x16`), upload image data (or query desktop fallback when clipboard has neither text nor DOM image), insert the returned host file path into the active session (bracketed when `bracketedPasteMode` is active), and localize error/warning notices in `hub/web/src/i18n/locales/`; verify with `npm test` and `npm run build` in `hub/web`.

## 5. End-to-End Integration & Packaging Verification

- [x] 5.1 Run full frontend (`npm test && npm run build` in `hub/web`) and backend (`go test ./...` in `hub`) test suites (outside tmux per `AGENTS.md`) and verify all tests pass after final edits.
- [x] 5.2 Verify macOS desktop build and live acceptance against a real remote SSH tmux session (`Shift`-drag copy, OSC 52 copy from remote tmux, Chinese IME punctuation `( ) : "` single-press input, and pasting a screenshot into a remote CLI agent prompt).
