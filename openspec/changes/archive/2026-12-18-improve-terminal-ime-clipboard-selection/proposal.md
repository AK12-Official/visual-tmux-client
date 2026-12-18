# Proposal: Improve Terminal IME, Cross-Host Clipboard, Selection, and Image Paste

## Why

Everyday terminal usage — especially on macOS desktop and when attaching to remote SSH hosts — hits four related friction points:
1. Under macOS Chinese IME, punctuation keys such as `(`, `)`, `:`, and `"` require pressing twice before the character appears in the terminal.
2. When attached to a remote SSH host, text copied inside remote tmux/TUI applications does not synchronize back to the local system clipboard.
3. Mouse selection while terminal mouse reporting is active diverges by OS (`Option+drag` on macOS vs `Shift+drag` on Linux), breaking muscle memory and compounding remote-copy failures on macOS.
4. Images in the local clipboard (e.g., screenshots) cannot be pasted into CLI AI agent prompts (such as `agy`, Claude Code, or Codex) running in a remote host terminal because xterm.js ignores non-text clipboard items and remote processes cannot read the local clipboard.

Fixing these four gaps together establishes consistent cross-platform input and seamless bidirectional clipboard/image workflows across local and remote hosts.

## What Changes

- **macOS Chinese IME punctuation input**: Fix single-press punctuation commitment (`():"` and similar IME-handled keys) in `TerminalSession` / desktop `WKWebView` without breaking existing CJK composition or introducing duplicate characters, backed by macOS event-trace verification.
- **Cross-host terminal-to-local clipboard sync (OSC 52 + remote tmux `set-clipboard`)**:
  - Register an OSC 52 handler in `TerminalSession` to decode clipboard write payloads (`Pc;Pd`, ignoring read queries `?` for security) and write them to the local clipboard via `copyText`.
  - Ensure `set-clipboard on` on both local and remote tmux servers (checking before mutating to avoid spurious repaints, and degrading gracefully on older tmux versions).
- **Unified `Shift+drag` selection across macOS and Linux**:
  - Disable `macOptionClickForcesSelection` on macOS (do not retain `Option+drag` forced selection) and override xterm.js selection forcing so `Shift+drag` uniformly forces local terminal selection on both macOS and Linux.
  - Update embedded help guides (`tmux-guide.en.md` / `tmux-guide.zh-CN.md`) and unit/DOM tests to reflect unified `Shift+drag` behavior.
- **Local clipboard image paste into local and remote terminals**:
  - Intercept terminal `paste` events (and optional image drag-and-drop) containing image payloads (`image/*`) when no plain text is present; fall back to a desktop native clipboard-image bridge endpoint when WebView omits image bytes from DOM `ClipboardEvent`.
  - Add a host-scoped hub endpoint that stores bounded temporary image files (`0600`) on the target host (local temp directory or remote host via SFTP) and returns the target-host file path, then inserts that path into the attached terminal via bracketed paste/input so remote CLI agents (`agy`, etc.) can read it directly. Keep `Ctrl+V` (`0x16`) untouched as raw terminal input.

## Capabilities

### New Capabilities

<!-- None: all changes extend or refine existing terminal, desktop, hub, and help capabilities. -->

### Modified Capabilities

- `web-session-manager`: Unify forced mouse selection on `Shift+drag` across macOS and Linux (removing `Option+drag` forced selection), support OSC 52 clipboard writes from attached sessions to the local clipboard, and support pasting/dropping local clipboard images as staged host paths into the active terminal.
- `desktop-application`: Ensure single-press macOS Chinese IME punctuation commitment in `WKWebView` and expose desktop clipboard image retrieval when needed for terminal image paste.
- `session-hub`: Ensure `set-clipboard on` on local and remote tmux servers alongside existing global options, and provide a bounded, host-scoped temporary image staging endpoint for terminal paste.
- `in-app-help`: Update embedded guide documentation from platform-specific `Option`/`Shift` selection wording to unified `Shift+drag` selection across platforms.

## Impact

- **Frontend (`hub/web/src/`)**: `terminal.ts`, `platform.ts`, `desktop.ts`, `App.vue`, `i18n/locales/*.ts`, `public/tmux-guide.*.md`, and unit/DOM tests (`terminal.test.ts`, etc.).
- **Hub Backend (`hub/internal/`)**: `tmux/client.go`, `host/remote_terminal.go` (or `host/remote_sessions.go`), `host/remote_files.go`, `transport/http/router.go` & `files.go`, `desktop/bridge.go`, and Go unit/integration tests.
- **Desktop Native (`hub/cmd/visual-tmux-desktop/`)**: macOS/Linux native clipboard image bridge handler (if needed when WebView `ClipboardEvent` omits image data) and macOS IME verification.
