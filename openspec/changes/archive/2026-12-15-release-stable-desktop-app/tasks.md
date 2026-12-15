# Tasks

## 1. Desktop Packaging & Version Alignment

- [x] 1.1 Update `scripts/package-desktop.sh` to default `DESKTOP_VERSION` to the repository's stable source version (`0.6.4`), support `DESKTOP_CHANNEL=release` (default) vs `DESKTOP_CHANNEL=dev`, remove `(development build)` from release DEB metadata, normalize macOS release filenames to `visual-tmux-desktop_${version}_darwin_${goarch}.zip` (`arm64`/`amd64`), and write an accurate ad-hoc signing notice in `SIGNING.txt`; verify by running a local macOS build and `DESKTOP_BINARY=... sh scripts/package-desktop.sh` in both `release` and `dev` channels and inspecting `Info.plist`, `SIGNING.txt`, and `codesign --verify --strict`.
- [x] 1.2 Update `scripts/notarize-desktop-macos.sh` so it accepts both `*_development-unsigned.zip` and `*_darwin_<arch>.zip` inputs cleanly; verify with `sh -n scripts/notarize-desktop-macos.sh` and confirm it still fails closed when signing credentials are absent.
- [x] 1.3 Extend `scripts/ci-version.mjs` and `scripts/ci-version.test.mjs` to validate that `scripts/package-desktop.sh`'s default `DESKTOP_VERSION` matches `hub/web/package.json`, `hub/web/package-lock.json`, `Makefile`, and `scripts/package.sh`; verify with `node --test 'scripts/ci-version.test.mjs'` and `node scripts/ci-version.mjs`.
- [x] 1.4 Add `build-desktop` and `package-desktop` targets to `Makefile` injecting `-trimpath -ldflags "-s -w -X main.version=$(VERSION) ..."` and calling `DESKTOP_VERSION=$(VERSION) DESKTOP_BINARY=... sh scripts/package-desktop.sh`; verify `make build-desktop` produces a binary whose `--version` equals `$(VERSION)`.

## 2. CI Release Pipeline & Fail-Closed Guardrails

- [x] 2.1 Update `.github/workflows/ci.yml` to add the `package-desktop` matrix job (`ubuntu-24.04`/`amd64`, `macos-15`/`arm64`, `macos-15-intel`/`amd64`, gated on `startsWith(github.ref, 'refs/tags/v')`) that reuses `web-dist`, builds `visual-tmux-desktop` with Go `1.26.10`, `CGO_ENABLED=1`, and `-X main.version=$VERSION`, packages via `scripts/package-desktop.sh`, runs post-package startup verification (`--version`, DEB install + Xvfb probe on Ubuntu, Launch Services `--spike --probe-startup` + `codesign --verify --strict` on macOS), and uploads `package-desktop-<os>-<arch>` artifacts.
- [x] 2.2 Update the `assemble` and `test` jobs in `.github/workflows/ci.yml` so `assemble` validates and hashes the 4 headless archives on non-tag runs and all 7 archives (4 headless + 3 desktop) into a unified `checksums.txt` on tag runs, while `publish` consumes `release-bundle` unchanged; verify workflow YAML syntax with `actionlint`.
- [x] 2.3 Update `.github/workflows/desktop-compatibility.yml` to pass `DESKTOP_CHANNEL=dev` and inject `-X main.version` during compatibility builds so PR development artifacts remain distinctly labeled and report a real version; verify with `actionlint`.
- [x] 2.4 Update `scripts/ci-status.mjs`, `scripts/ci-status.test.mjs`, and `hub/internal/testutil/workflow_test.go` to enforce the new `package-desktop` DAG edges, tag-only execution condition, fail-closed `assemble` and `test` rules, and `publish` isolation; verify with `node --test 'scripts/ci-*.test.mjs'` and `cd hub && go test ./internal/testutil/...`.

## 3. Documentation & User Guidance

- [x] 3.1 Update `README.md` and `README.zh-CN.md` to remove the experimental label from the desktop app, highlight downloadable desktop packages in Quick Start (Ubuntu `.deb` installation and macOS `.app` ZIP installation with `xattr -cr "Visual Tmux Client.app"` Gatekeeper guidance), and keep source-build steps in the build/development section; verify links and commands match the actual artifact names.
- [x] 3.2 Update `docs/desktop.md` and `CONTRIBUTING.md` to document official desktop release artifacts, ad-hoc macOS signing status and Gatekeeper first-launch steps, and the updated version-bump checklist (including `scripts/package-desktop.sh`) and 7-archive release flow; verify all referenced file paths and commands are accurate.

## 4. Integration Verification

- [x] 4.1 Run the full local validation suite (`node --test 'scripts/ci-*.test.mjs'`, `cd hub && go test ./internal/testutil/...`, `actionlint` if installed, and `make build-desktop` + `make package-desktop` on macOS) and confirm all checks pass without touching real tmux servers or weakening isolation helpers.

## Workflow follow-up

- Merge the implementation PR into `main` and confirm both `CI` and `Desktop compatibility` workflows pass.
- Prepare a `v0.7.0` release bump PR updating all version files (`Makefile`, `scripts/package.sh`, `scripts/package-desktop.sh`, `hub/web/package.json`, `hub/web/package-lock.json`) and adding `docs/release-v0.7.0.md`, then tag `v0.7.0` on `main` to publish the first stable desktop + headless GitHub Release.
- Archive this OpenSpec change (`openspec-archive-change`) after implementation and verification are complete.
