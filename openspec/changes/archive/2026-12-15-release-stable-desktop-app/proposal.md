# Proposal

## Why

The native desktop application (`visual-tmux-desktop`) has completed its implementation verification and long-running stability fixes, and has proven stable in daily use. However, it is still labeled as experimental and omitted from GitHub Releases, forcing users to build it from source. Integrating the three verified desktop targets into the official release pipeline lets users download and install the desktop app directly alongside the existing headless server archives.

## What Changes

- Integrate official desktop packaging into `.github/workflows/ci.yml` for release tag runs (`refs/tags/v*`), building and verifying the three supported desktop packages (`Ubuntu 24.04 amd64` `.deb`, `macOS arm64` `.app` ZIP, and `macOS amd64` `.app` ZIP) and publishing them in the same GitHub Release with a unified `checksums.txt` alongside the four existing headless archives.
- Update `scripts/package-desktop.sh` to support stable release packaging: align its default version with the repository source version, remove development-only labels (`(development build)`, `_development-unsigned`) from release artifacts, and keep optional notarization (`scripts/notarize-desktop-macos.sh`) compatible for future use.
- Inject `-X main.version=$VERSION` when building `visual-tmux-desktop` in release and local builds so `visual-tmux-desktop --version` matches the package metadata (`DEBIAN/control`, `Info.plist`) and headless builds.
- Document and label macOS release packages honestly as ad-hoc signed / not notarized (since no Apple Developer ID certificate is configured), providing clear Gatekeeper first-launch instructions (`xattr -cr`) instead of claiming Developer ID notarization.
- Extend `scripts/ci-version.mjs`, `scripts/ci-status.mjs`, their Node unit tests, and `hub/internal/testutil/workflow_test.go` so the desktop version default and desktop release job obey the repository's fail-closed release DAG and required-check contract without slowing down ordinary non-tag PRs.
- Add desktop build/package targets to `Makefile` and update `README.md`, `README.zh-CN.md`, `docs/desktop.md`, and `CONTRIBUTING.md` to graduate the desktop app from experimental status and document installation and release steps.

## Capabilities

### New Capabilities

None.

### Modified Capabilities

- `desktop-application`: Graduate desktop distribution from development-only workflow artifacts to official GitHub Release artifacts for Ubuntu 24.04 amd64 (`.deb`) and macOS arm64/amd64 (ad-hoc signed `.app` ZIP), with unified SHA-256 checksums, injected release versions, and honest unsigned/ad-hoc macOS labeling and Gatekeeper guidance.

## Impact

- **CI & Release Tooling**: `.github/workflows/ci.yml`, `.github/workflows/desktop-compatibility.yml`, `scripts/package-desktop.sh`, `scripts/notarize-desktop-macos.sh`, `scripts/ci-version.mjs`, `scripts/ci-status.mjs`, `scripts/ci-version.test.mjs`, `scripts/ci-status.test.mjs`, `hub/internal/testutil/workflow_test.go`, `Makefile`.
- **Documentation**: `README.md`, `README.zh-CN.md`, `docs/desktop.md`, `CONTRIBUTING.md`.
- **Compatibility**: No breaking changes to runtime behavior, configuration files, host state storage, or the four existing headless release archives (`visual-tmux-client_<version>_<os>_<arch>.tar.gz`).
