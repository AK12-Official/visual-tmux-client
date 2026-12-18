# Design: Terminal IME, Cross-Host Clipboard, Unified Selection, and Image Paste

## Context

See `proposal.md` for motivation. Key codebase constraints observed:
- The terminal UI is backed by `@xterm/xterm` `^6.0.0` in `hub/web/src/terminal.ts` (`TerminalSession`).
- `hub/web/node_modules/@xterm/xterm/src/browser/services/SelectionService.ts` hardcodes `Browser.isMac ? event.altKey && macOptionClickForcesSelection : event.shiftKey` inside `shouldForceSelection(event)`, which forced `terminal.ts` to set `macOptionClickForcesSelection: true` previously.
- `hub/web/node_modules/@xterm/xterm/src/browser/input/CompositionHelper.ts` handles `keyCode === 229` via `_handleAnyTextareaChanges()` (`setTimeout(0)` diff on `textarea.value`) and leaves `textarea.value` populated across compositions, while `CoreBrowserTerminal._inputEvent` skips `insertText` events when `ev.composed && this._keyDownSeen`.
- `hub/internal/tmux/client.go` sets `mouse on` locally in `EnsureGlobalOptions`, whereas `hub/internal/host/remote_terminal.go` attaches via `tmux -u attach-session` without ensuring `mouse` or `set-clipboard` on remote tmux servers, and `terminal.ts` has no OSC 52 parser handler.
- `hub/web/src/platform.ts` routes desktop clipboard writes through `/api/desktop/clipboard` (`hub/cmd/visual-tmux-desktop/actions.go`) and browser clipboard writes through `navigator.clipboard.writeText`.
- `hub/internal/host/remote_files.go` already owns per-host SFTP connections and bounded remote writes (`stageFilePerm = 0600`).

## Goals / Non-Goals

**Goals:**
- Commit macOS Chinese IME punctuation (`():"` and similar keys) on the first keystroke without double-commit regressions on CJK composition.
- Sync remote tmux/TUI copy events (OSC 52) to the local system clipboard automatically, and ensure remote/local tmux servers emit OSC 52 (`set-clipboard on`).
- Unify forced local mouse selection on `Shift+drag` across both macOS and Linux, removing `Option+drag` forced selection on macOS.
- Allow pasting local clipboard images (and dropping image files) into local or remote terminals by staging bounded temporary files on the target host and inserting the target-host file path into the active terminal.

**Non-Goals:**
- Supporting OSC 52 clipboard **read** queries (`?`) from remote sessions (explicitly blocked for security/privacy).
- Intercepting raw `Ctrl+V` (`0x16`) as an image paste trigger (preserves shell/vim `Ctrl+V` behavior; system paste `Cmd+V` / `Ctrl+Shift+V` / Edit->Paste is used).
- Supporting non-localhost plain-HTTP browser clipboard writes (browsers disallow `navigator.clipboard` outside HTTPS/localhost).
- Building an automatic remote temp-file garbage-collection daemon across SSH hosts (files live in OS temp directories with `0600` permissions).

## Decisions

### 1. macOS Chinese IME punctuation fix (`WKWebView` + `@xterm/xterm`)
- **Decision**: Capture an exact DOM event trace (`keydown`, `keypress`, `compositionstart`, `compositionupdate`, `compositionend`, `input`, and `textarea.value`) in macOS `WKWebView` under Chinese IME for `(`, `)`, `:`, `"` before writing the fix, then implement a targeted event-lifecycle bridge in `TerminalSession` (on `term.textarea` / custom key handler) rather than forking `@xterm/xterm`.
- **Rationale**: In `WKWebView` on macOS, Chinese IME punctuation often exhibits async `textarea.value` / `compositionend` timing relative to `keydown(229)` or `input(insertText)`. An outer wrapper in `TerminalSession` stays upgrade-safe across xterm patch updates and keeps existing Linux IBus composition behavior intact.
- **Alternative considered**: Patching `node_modules/@xterm/xterm` via `patch-package`. Rejected unless outer event handling proves impossible because xterm patches are brittle on dependency bumps.

### 2. Cross-host clipboard sync (OSC 52 + `set-clipboard on`)
- **Decision (Frontend)**: Register `this.term.parser.registerOscHandler(52, ...)` in `TerminalSession`.
  - Parse `<selection>;<payload>`. Ignore `?` queries and empty payloads; validate/decode base64 as UTF-8; enforce a bounded payload cap (e.g., 2 MiB decoded / ~2.7 MiB base64) to guard against terminal flooding; write via `copyText(decoded)` with warning toast on failure (reusing existing `terminal.copyBlockedNotice` / `copyInsecureContextNotice`).
- **Decision (Backend tmux)**:
  - Add `{"-s", "set-clipboard", "on"}` (server scope `-s`) to `globalOptions` in `hub/internal/tmux/client.go`.
  - Extract or share the idempotent check-before-set logic so `RemoteProcessFactory.NewProcess` (and/or `RemoteSessionBackend.Create`) also verifies `show-options` before running `set-option` on the remote host via the SSH control connection (`f.lease.GetControl(ctx)`), guarding against older tmux versions that do not recognize `set-clipboard` (or `terminal-features`) so attachment never fails solely because of an unsupported option.
  - Also verify `tmux` `TERM=xterm-256color` behavior: when `set-clipboard on` is set, tmux emits OSC 52 even over SSH `xterm-256color` (or check if `terminal-features` / `Ms` override is needed on tmux 3.2+).
- **Alternative considered**: Polling `tmux show-buffer` from the hub. Rejected because it misses in-terminal apps (vim/neovim/less), adds SSH polling overhead, and conflicts with multi-session selection semantics.

### 3. Unified `Shift+drag` selection across macOS and Linux
- **Decision**:
  - Set `macOptionClickForcesSelection: false` in `TerminalSession`'s `Terminal` constructor options so `Option+drag` on macOS no longer forces local selection.
  - Override selection forcing for `TerminalSession` so `Shift+mousedown` (primary button, `!altKey && !ctrlKey && !metaKey`) forces local xterm selection on macOS just as on Linux: wrap `SelectionService.shouldForceSelection` (via the terminal instance's selection service or prototype adapter with a defensive guard and unit test) to return `event.shiftKey` uniformly across platforms.
  - Update `hub/web/public/tmux-guide.en.md` and `tmux-guide.zh-CN.md` to document `Shift+drag` uniformly.
- **Rationale**: Modifying `macOptionClickForcesSelection` alone only disables `Option+drag`; xterm 6.0.0 offers no `macShiftClickForcesSelection` option, so adapting `shouldForceSelection` is the cleanest way to make `Shift+drag` work identically on macOS without patching `node_modules`.

### 4. Local clipboard image paste to local/remote terminals
- **Decision (Frontend trigger & fallback)**:
  - Attach a `paste` listener in capture phase on `this.container` (before xterm's `handlePasteEvent` on `textarea`/`element`) and an optional `dragover`/`drop` listener for image files.
  - If `clipboardData` contains plain text (`getData('text/plain')` non-empty), let xterm handle text paste normally.
  - If `clipboardData` has an `image/*` item/file (and no plain text), `preventDefault()` + `stopPropagation()`, upload the blob to the hub staging endpoint, and insert the returned path using `insertText` (bracketed if `term.modes.bracketedPasteMode` is active, matching xterm `paste()`).
  - If `isDesktop()` and the WebView `ClipboardEvent` contains neither plain text nor image files (which can happen in WKWebView/WebKitGTK for Finder-copied images or certain screenshot formats), query a new desktop bridge endpoint (`GET/POST /api/desktop/clipboard-image`) that inspects the native OS clipboard (`NSPasteboard` on macOS / GTK clipboard on Linux) and returns PNG bytes if an image is present.
- **Decision (Hub staging endpoint)**:
  - Add `POST /api/hosts/{id}/terminal-paste-image` (authenticated via central bearer + CSRF/origin checks like other `/api/hosts/{id}/...` routes).
  - Validate content type (`image/png`, `image/jpeg`, `image/webp`, `image/gif`) and bound body size (e.g., `min(MaxFileSize, 20 MiB)` or `MaxFileSize` when > 0, with a sensible default cap when `MaxFileSize` is 0). Note: this endpoint is scoped to terminal paste and writes only a freshly generated unique filename (`vtc-paste-<random>.<ext>`) with `0600` permissions in the target host's temp directory (`/tmp` or remote `$TMPDIR`/`/tmp`), separate from `files.enabled` browser file-manager roots so terminal image paste works regardless of file-manager root confinement.
  - Local host writes via `os.CreateTemp` (`0600`); remote host writes via the existing SFTP pool/connection (`hub/internal/host/`) using `O_CREATE|O_EXCL|O_WRONLY` + `Chmod(0600)`.
  - Return JSON `{ "path": "<target-host-path>" }`. Frontend surfaces errors via `hooks.onNotice(..., 'warning')` (or `'error'`) and never inserts a path on failure.

## Risks / Trade-offs

- **[Risk] macOS WKWebView IME event ordering differs between Chromium and Safari/WKWebView** → Mitigation: Instrument and record the real `WKWebView` event sequence on macOS first before finalizing the `TerminalSession` IME handler, and verify both CJK pinyin words and punctuation (`():"`) in desktop acceptance checks.
- **[Risk] Accessing xterm's internal `_core._selectionService.shouldForceSelection` relies on non-public API** → Mitigation: Guard with runtime method check + fallback, pin `@xterm/xterm` `^6.0.0`, and add a unit/DOM test against real `@xterm/xterm` to fail fast if an upgrade renames it.
- **[Risk] Older remote tmux (< 2.6 or custom terminfo) behaves differently with `set-clipboard on`** → Mitigation: Treat `set-option -s set-clipboard on` failure on remote attach as non-fatal (log/ignore) so attachment never breaks; test against real tmux in `hub/internal/tmux` and `hub/internal/host` integration tests.
- **[Risk] Temp pasted images accumulate in `/tmp` on remote hosts** → Mitigation: Use `0600` permissions, strict size caps, and unique names in `/tmp` (standard OS tmp reaper cleans `/tmp`; explicit user-facing path requires the file to remain readable until the CLI agent finishes reading it).
