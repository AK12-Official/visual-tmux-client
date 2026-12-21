# Visual Tmux Client

[简体中文](README.zh-CN.md) | English

**Visual Tmux Client (VTC)** is a lightweight, self-hosted client for managing local and remote SSH `tmux` sessions and files from a browser or native desktop window. The Vue 3 + xterm.js frontend is embedded into a single Go binary with no external runtime dependencies beyond `tmux` (and SSH/SFTP on remote hosts).

## Features

- **Sessions & Terminal**
  - List, create, rename, reorder/pin, and terminate `tmux` sessions individually or in batches (supports Unicode/Chinese names up to 64 characters).
  - Full xterm.js terminal with mouse-wheel scrollback, font-size controls, fullscreen mode, activity indicators, and automatic reconnect.
  - Preserves sessions across disconnects and restarts (`exit-unattached off`, `destroy-unattached off`, `remain-on-exit failed`).
- **Multi-Host & Proxy**
  - Manage the local host and multiple remote SSH hosts in one workspace with isolated per-host sessions, connection pools, and keepalives.
  - SSH password and private key (ed25519 / RSA / ECDSA, with passphrase) authentication with strict Trust-On-First-Use (TOFU) host key pinning.
  - Optional SOCKS5 proxy in **Settings**, applied to all remote SSH/SFTP connections and exported as standard proxy variables to newly created local sessions.
- **File Manager**
  - Browse, preview (Markdown & images), edit (multi-tab editor), create, rename, delete, and download files locally or over SFTP.
  - Opens at the active pane's working directory and lets you insert file paths directly into the terminal.
- **Bilingual UI & Desktop Mode**
  - English and Simplified Chinese interface with a built-in bilingual `tmux` guide.
  - Available as a native desktop app (`visual-tmux-desktop`) or a headless web server (`visual-tmux-client`).

## Requirements

- **Runtime**: macOS or Linux, `tmux` 3.3+ (tested on 3.7b/3.8), and a modern browser (or native desktop WebView).
- **Build from source**: Go 1.26.3+ (1.26.10 pinned for desktop) and Node.js 24+.

## Quick Start

### Desktop App (`visual-tmux-desktop`)

The desktop app hosts the same Vue UI and Go backend inside a native Wails v3 window with automatic loopback sign-in. Download a package from the [Releases](https://github.com/AK12-Official/visual-tmux-client/releases) page:

- **macOS (`arm64` / `amd64`, macOS 12+)**: Download `visual-tmux-desktop_<version>_darwin_arm64.zip` (Apple Silicon) or `visual-tmux-desktop_<version>_darwin_amd64.zip` (Intel), unzip it, and move `Visual Tmux Client.app` to `/Applications`.
  - Release builds are ad-hoc signed without Apple Developer ID notarization. If macOS Gatekeeper blocks the first launch, clear the quarantine attribute and open the app again:
    ```sh
    xattr -cr "/Applications/Visual Tmux Client.app"
    ```
- **Ubuntu 24.04 (`amd64`)**: Download `visual-tmux-desktop_<version>_amd64.deb` and install it with `apt` so GTK4/WebKitGTK dependencies and the AppArmor profile are configured automatically:
  ```sh
  sudo apt install ./visual-tmux-desktop_<version>_amd64.deb
  ```

See [docs/desktop.md](docs/desktop.md) for configuration, source builds, AppArmor, and platform notes.

### Web Server (`visual-tmux-client`)

Download a release archive from the [Releases](https://github.com/AK12-Official/visual-tmux-client/releases) page or build from source, then run:

```sh
./visual-tmux-client
```

By default, VTC listens on `http://127.0.0.1:7690` and prints the access URL and Bearer token on startup.

```sh
# Use a fixed token
VISUAL_TMUX_CLIENT_TOKEN="$(openssl rand -base64 32)" ./visual-tmux-client

# Load a custom YAML configuration
./visual-tmux-client --config configs/visual-tmux-client.example.yaml
```

> **Terminal text selection tip**: Because VTC enables `mouse on` in tmux for wheel scrolling, hold **`Option` + drag** on macOS (then press **`Cmd+C`**) or **`Shift` + drag** on Linux/Windows (then press **`Ctrl+C`** / **`Ctrl+Shift+C`**) to select and copy text locally.

## Configuration

Settings resolve in order: **CLI flags** → **Environment variables** → **YAML config** (`--config`, `VISUAL_TMUX_CLIENT_CONFIG`, or `./visual-tmux-client.yaml`) → **Built-in defaults**.

See [configs/visual-tmux-client.example.yaml](configs/visual-tmux-client.example.yaml) for the complete, commented YAML schema.

### CLI Flags

| Flag | Default | Description |
| --- | --- | --- |
| `-addr` | `127.0.0.1:7690` | Listen address (`host:port`; server mode only) |
| `-config` | `""` | Path to YAML configuration file |
| `-version` | `false` | Print version and exit |

### Environment Variables

| Variable | Default | Description |
| --- | --- | --- |
| `VISUAL_TMUX_CLIENT_CONFIG` | Unset | Path to YAML configuration file |
| `VISUAL_TMUX_CLIENT_ADDR` | `127.0.0.1:7690` | Listen address (`host:port`; managed in desktop mode) |
| `VISUAL_TMUX_CLIENT_TOKEN` | Random at startup | Shared Bearer token for authentication (managed in desktop mode) |
| `VISUAL_TMUX_CLIENT_ORIGIN` | Same-host | Allowed WebSocket origin (e.g. `https://tmux.example.com`; managed in desktop mode) |
| `VISUAL_TMUX_CLIENT_TMUX_PATH` | From `PATH` | Path to `tmux` binary |
| `VISUAL_TMUX_CLIENT_HOSTS_STATE_DIR` | `<OS user config dir>/visual-tmux-client` | Directory storing `hosts.db`, `master.key`, and `owner.lock` |
| `VISUAL_TMUX_CLIENT_HOSTS_MASTER_KEY_FILE` | `<state_dir>/master.key` | 32-byte AES-256-GCM master key for stored host credentials |

## Key Operational Notes

- **Session preservation**: VTC sets `exit-unattached off`, `destroy-unattached off`, and `remain-on-exit failed` globally on the target tmux server (existing session/window overrides still win). After a failed command, run `respawn-pane` in tmux (`Ctrl+b :`) to restart the pane.
- **File access**: Set `files.enabled: false` to disable the file manager for both local and remote hosts; `/proc`, `/sys`, and `/dev` are always blocked in both modes. Local operations default to the hub OS user's permissions (or set `files.roots` to confine local access to specific directories), and remote hosts use SFTP v3 under the SSH user's permissions.
- **Security & state**: VTC uses a single-admin Bearer token model with 30-second single-use WebSocket tickets. Stored SSH credentials in `hosts.db` are encrypted with `master.key` — **back up both files together** and mount `state_dir` persistently in Docker/Kubernetes. Put VTC behind HTTPS with a strong token and explicit `origin` before exposing it beyond loopback (see [SECURITY.md](SECURITY.md)).

## Build & Development

```sh
make build           # Build frontend and compile hub/visual-tmux-client
make build-desktop   # Build frontend and compile ./visual-tmux-desktop (CGO required)
make test            # Run frontend tests, Go tests, and go vet
make lint            # Run golangci-lint (v2.13.2)
make fmt             # Format Go source files
make package         # Build headless release archive(s) under release/
make package-desktop # Build native desktop package under desktop-packages/
make clean           # Remove build outputs
```

Cross-platform packaging example:

```sh
TARGETS="darwin/arm64 darwin/amd64 linux/arm64 linux/amd64" make package
```

## Project Structure

```text
hub/cmd/visual-tmux-client/   Headless web server entry point
hub/cmd/visual-tmux-desktop/  Native desktop entry point (Wails v3)
hub/internal/app/             Application lifecycle and graceful shutdown
hub/internal/auth/            Bearer token auth and single-use WebSocket tickets
hub/internal/config/          YAML/env/flag configuration loader
hub/internal/desktop/         Desktop window bridge, preferences, and downloads
hub/internal/files/           Local file manager operations and root confinement
hub/internal/host/            Multi-host SSH registry, pooling, TOFU, SFTP, and SOCKS5 proxy
hub/internal/session/         Session domain model, validation, and service
hub/internal/terminal/        Terminal backpressure buffer and attachment pump
hub/internal/tmux/            Tmux CLI wrapper, PTY attachment, and UTF-8/env handling
hub/internal/transport/       HTTP REST API, SPA handler, and WebSocket transport
hub/web/                      Vue 3 + TypeScript + xterm.js frontend
configs/                      Example YAML configuration
docs/                         Desktop guides and release notes
```

## Contributing & License

Contributions and bug reports are welcome — see [CONTRIBUTING.md](CONTRIBUTING.md) and [SECURITY.md](SECURITY.md).

Licensed under the [MIT + NO CLAUDE License (MITNC-1.0)](LICENSE) © 2026 AK12-Official and contributors.
