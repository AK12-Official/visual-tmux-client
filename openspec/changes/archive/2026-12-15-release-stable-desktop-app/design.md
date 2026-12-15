# Design

## Context

See [proposal.md](proposal.md) for motivation and scope.

Current release and desktop CI architecture:
- `.github/workflows/ci.yml` implements a single validated release DAG (`changes` → `validate` → `package` → `assemble` → `test` → `publish`) guarded by `hub/internal/testutil/workflow_test.go`, `scripts/ci-version.mjs`, and `scripts/ci-status.mjs`. Only `publish` has `contents: write`, and `TestNoIndependentReleaseWorkflow` forbids any other workflow from publishing releases.
- `.github/workflows/desktop-compatibility.yml` builds and probes `visual-tmux-desktop` on `ubuntu-24.04` (`amd64`), `macos-15` (`arm64`), and `macos-15-intel` (`amd64`) for desktop-related PRs and manual dispatches, uploading development workflow artifacts.
- `scripts/package-desktop.sh` packages `.deb` and macOS `.app` ZIPs, currently hardcoding `0.6.4-desktop.dev`, `(development build)`, and `_development-unsigned.zip`.
- `hub/cmd/visual-tmux-desktop/main.go` already defines `var version = "dev"` for `-X main.version=<version>` linker injection, matching the headless binary.

## Goals / Non-Goals

**Goals:**
- Publish the three verified desktop packages (`linux_amd64` `.deb`, `darwin_arm64` `.zip`, `darwin_amd64` `.zip`) inside the existing `.github/workflows/ci.yml` release DAG so every GitHub Release includes all 7 archives and one unified `checksums.txt`.
- Keep PR CI fast and economical by running `package-desktop` in `ci.yml` only on release tags (`refs/tags/v*`), while keeping PR desktop validation in `desktop-compatibility.yml`.
- Preserve the fail-closed CI invariant (`test` required check, `ci-status.mjs`, `workflow_test.go`, and `ci-version.mjs`).
- Produce clean, honest release artifact names and metadata for ad-hoc signed macOS packages without breaking the optional `scripts/notarize-desktop-macos.sh` workflow for future Developer ID adoption.

**Non-Goals:**
- Adding new desktop target platforms (e.g., Linux `arm64`, Windows, AppImage, DMG) in this change.
- Acquiring or configuring Apple Developer ID signing/notarization credentials.
- Adding in-app auto-update functionality.
- Modifying desktop runtime behavior, IPC, authentication, or preference storage.

## Decisions

### 1. Gate `package-desktop` in `ci.yml` on release tags (`refs/tags/v*`)

- **Choice**: Add a `package-desktop` matrix job (`ubuntu-24.04`/`amd64`, `macos-15`/`arm64`, `macos-15-intel`/`amd64`) to `.github/workflows/ci.yml` with `needs: [changes, validate]` and `if: startsWith(github.ref, 'refs/tags/v')`.
- **Rationale**:
  - `TestNoIndependentReleaseWorkflow` requires all release publishing to stay inside `ci.yml`.
  - Desktop-affecting PRs already run full native build, packaging, and real-WebView probes in `desktop-compatibility.yml`. Running a second 3-runner native desktop matrix on every PR and `main` push in `ci.yml` would duplicate macOS runner usage without adding coverage.
  - On tag pushes (`refs/tags/v*`), `changes.outputs.full` is always `'true'`, so `validate` → `package` + `package-desktop` → `assemble` → `test` → `publish` runs end-to-end and fails closed if any desktop build, package check, or startup probe fails.
- **Alternative considered**: Running `package-desktop` on every `full == 'true'` run. Rejected due to redundant macOS runner cost and overlap with `desktop-compatibility.yml`.

### 2. Keep `assemble` as the single bundle-and-checksum aggregator

- **Choice**: Have `assemble` depend on `[changes, validate, package, package-desktop]` with an explicit condition that runs whenever `validate` and `package` succeed AND either `package-desktop` succeeded (tag runs) or `package-desktop` was skipped on a non-tag run:
  ```yaml
  if: >-
    always() &&
    needs.changes.outputs.full == 'true' &&
    needs.validate.result == 'success' &&
    needs.package.result == 'success' &&
    (needs.package-desktop.result == 'success' ||
      (!startsWith(github.ref, 'refs/tags/v') && needs.package-desktop.result == 'skipped'))
  ```
- **Rationale**:
  - In GitHub Actions, a job whose `needs` includes a `skipped` job is itself skipped unless `always()` is used with explicit per-dependency result checks.
  - On non-tag runs, `assemble` verifies and hashes the 4 headless archives as before.
  - On tag runs, `assemble` downloads both `package-*` and `package-desktop-*`, verifies all 7 expected archives exist and are non-empty, writes one unified `checksums.txt`, and uploads `release-bundle`. `publish` remains unchanged and simply verifies `checksums.txt` and publishes `artifacts/*`.
  - `test` (`needs: [changes, validate, package, package-desktop, assemble]`) delegates status validation to `scripts/ci-status.mjs`, which now also receives `GITHUB_REF` (or an explicit `IS_TAG` / `release` output from `changes`) to assert `package-desktop` is `success` on tags and `skipped` otherwise.
- **Alternative considered**: Adding a separate `assemble-release` job. Rejected because it splits bundle verification and duplicates `checksums.txt` logic.

### 3. Artifact naming and release vs. development packaging mode

- **Choice**:
  - Align `scripts/package-desktop.sh` default `DESKTOP_VERSION` with `VERSION` (e.g., `0.7.0`, matching `Makefile`, `scripts/package.sh`, `hub/web/package.json`, `hub/web/package-lock.json`) and validate it in `scripts/ci-version.mjs`.
  - Introduce `DESKTOP_CHANNEL` (`release` default, or `dev` used by `desktop-compatibility.yml`):
    - **Release channel** (`DESKTOP_CHANNEL=release`):
      - Linux DEB: `visual-tmux-desktop_${version}_amd64.deb`, `Description: Visual tmux desktop workspace` (no `(development build)` suffix).
      - macOS ZIP: `visual-tmux-desktop_${version}_darwin_${goarch}.zip` (using `arm64` / `amd64` consistently with headless `darwin_arm64` / `darwin_amd64` instead of `uname -m`'s `x86_64`), with `SIGNING.txt` stating: `Ad-hoc signed release build (no Apple Developer ID or notarization).`
    - **Dev channel** (`DESKTOP_CHANNEL=dev`, used by `desktop-compatibility.yml`):
      - Preserves development labeling (`(development build)` in DEB, `_development-unsigned.zip` suffix for macOS) so compatibility workflow artifacts remain unmistakably non-release builds.
  - Update `scripts/notarize-desktop-macos.sh` to accept either `*_development-unsigned.zip` or `*_darwin_<arch>.zip` cleanly so optional notarization remains ready if a Developer ID certificate is added later.
- **Rationale**:
  - Using `darwin_arm64` and `darwin_amd64` matches the existing headless naming (`visual-tmux-client_${VERSION}_darwin_arm64.tar.gz`) and avoids mixing `x86_64` and `amd64` in the same GitHub Release asset list.
  - Keeping `DESKTOP_CHANNEL=dev` for `desktop-compatibility.yml` ensures PR compatibility artifacts are never mistaken for releases.
- **Alternative considered**: Keeping `uname -m` (`x86_64`) in macOS desktop filenames. Rejected because headless assets in the same release use `amd64`.

### 4. Version injection and Go toolchain in `package-desktop`

- **Choice**:
  - Pass `-trimpath -ldflags "-s -w -X main.version=$VERSION $native_linker_flags"` when compiling `visual-tmux-desktop` in `ci.yml` (`package-desktop`), `desktop-compatibility.yml`, and `Makefile`.
  - Keep `go-version: '1.26.10'` and `GOTOOLCHAIN=go1.26.10` with `CGO_ENABLED=1` and `MACOSX_DEPLOYMENT_TARGET=12.0` for `package-desktop` in `ci.yml`, matching the verified desktop compatibility toolchain.
  - Include lightweight post-package smoke checks in `package-desktop` (`visual-tmux-desktop --version` check, DEB install + headless Xvfb `--spike --probe` on Ubuntu, and Launch Services `--spike --probe-startup` + `codesign --verify --strict` on macOS) before uploading the artifact to `assemble`.
- **Rationale**: Guarantees that every published desktop package has been built with the verified toolchain, embeds the exact release version, and passes packaged startup verification before reaching GitHub Releases.

## Risks / Trade-offs

- **[Risk] First tag run exercises `ci.yml`'s `package-desktop` job for the first time** → Mitigation: Share `scripts/package-desktop.sh` with `desktop-compatibility.yml` (which runs on PRs), validate workflow syntax with `actionlint`, and enforce DAG invariants in `hub/internal/testutil/workflow_test.go` and `scripts/ci-status.test.mjs`.
- **[Risk] macOS Gatekeeper blocks first launch of ad-hoc signed `.app` downloaded via browser (quarantine attribute)** → Mitigation: Document the exact `xattr -cr "Visual Tmux Client.app"` command and System Settings fallback prominently in `README.md`, `README.zh-CN.md`, `docs/desktop.md`, and release notes.
- **[Risk] Ubuntu runner apt mirror timeouts during tag release** → Mitigation: Reuse the HTTPS mirror rewrite and retry flags already proven in `desktop-compatibility.yml`.
- **[Risk] Version bump forgets `scripts/package-desktop.sh`** → Mitigation: Add `scripts/package-desktop.sh` to `scripts/ci-version.mjs` so CI fails immediately if any source version default drifts.

## Migration Plan

1. Implement the script, CI workflow, test, `Makefile`, and documentation updates in a PR targeting `main` (without changing the current version yet, or bumping to `0.7.0` in the release prep PR following `CONTRIBUTING.md`).
2. Verify `make test`, `make lint`, `actionlint`, and `desktop-compatibility.yml` pass on the PR.
3. Merge into `main`, then create and push the `v0.7.0` release tag per `CONTRIBUTING.md` to publish the first stable desktop + headless GitHub Release.
4. Rollback: If a tag build fails before `publish`, no release is created; fix forward on `main` and cut a new version if a release is already published.
