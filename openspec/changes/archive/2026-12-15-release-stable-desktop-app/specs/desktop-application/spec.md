# Spec Delta

## MODIFIED Requirements

### Requirement: Linux and macOS desktop distribution evidence

Desktop release artifacts SHALL be published alongside headless release archives in the official GitHub Release for the documented supported targets: Ubuntu 24.04 amd64 (`.deb`) and macOS arm64/amd64 (`.app` ZIP) with a documented minimum deployment target. Packages SHALL include embedded frontend assets and launch integration, declare native runtime/tmux requirements, inject the release version into both the desktop binary (`--version`) and package metadata, and be covered by the release's unified SHA-256 `checksums.txt`. Desktop artifacts SHALL remain distinct from existing headless archives. Claimed supported combinations SHALL have native build/package checks and recorded real-WebView acceptance evidence for startup, authentication, input, clipboard, resize/fullscreen, file saving, preference restart and session survival; Linux evidence SHALL cover Wayland and X11. Release builds MUST NOT carry development-only labels; macOS packages built without an Apple Developer ID certificate SHALL be honestly documented and labeled as ad-hoc signed / not notarized with Gatekeeper first-launch guidance, while signed/notarized release claims SHALL require verification.

#### Scenario: Install desktop artifact
- **WHEN** a user installs the released desktop artifact on a documented target with its declared dependencies
- **THEN** a desktop launcher starts the embedded workspace without building assets or manually starting a backend, and `visual-tmux-desktop --version` reports the release version

#### Scenario: Official release publishes desktop and headless artifacts together
- **WHEN** a release tag `vX.Y.Z` is pushed to `main` and passes the validated CI pipeline
- **THEN** the published GitHub Release contains the four headless archives, the three desktop packages (`Ubuntu 24.04 amd64` `.deb`, `macOS arm64` `.app` ZIP, `macOS amd64` `.app` ZIP), and a unified `checksums.txt` whose SHA-256 entries verify every published archive

#### Scenario: Ad-hoc signed macOS release package
- **WHEN** a macOS release package is produced without an Apple Developer ID certificate
- **THEN** the bundle passes strict ad-hoc `codesign --verify`, carries an accurate ad-hoc signing notice rather than a Developer ID or development-only claim, and release documentation explains how to allow first launch under macOS Gatekeeper

#### Scenario: Platform not exercised
- **WHEN** runtime acceptance has not been performed for a target combination
- **THEN** its verification remains explicitly pending and it is not represented as validated support

#### Scenario: Headless build remains independent
- **WHEN** the original headless CI and release process runs without native desktop development libraries
- **THEN** its ordinary tests and four existing platform builds remain usable independently of desktop packages
