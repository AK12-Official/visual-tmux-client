## MODIFIED Requirements

### Requirement: Host-scoped session operations

The hub SHALL resolve each session and terminal request to its explicit host. Existing listing, naming, exact targeting, pane summary, mouse and clipboard configuration, and session persistence behavior SHALL apply on that host. Remote creation SHALL use the SSH user's home rather than the Hub user's home. Local routes SHALL remain compatible. An unreachable host SHALL NOT be reported as an empty list or missing session.

#### Scenario: Identical names

- **WHEN** hosts A and B both have a session named dev and a caller terminates A's dev
- **THEN** only A's dev is terminated and B's dev remains untouched

#### Scenario: Remote host unavailable

- **WHEN** session lookup fails because SSH cannot connect
- **THEN** the hub reports host unavailability rather than session-not-found or an empty successful list

#### Scenario: Existing local caller

- **WHEN** a caller uses the existing local session and ticket routes
- **THEN** the request continues to operate on the local tmux server with existing behavior

#### Scenario: Remote attachment ensures clipboard propagation

- **WHEN** a caller attaches to a session on an SSH host
- **THEN** the hub ensures `set-clipboard on` on that remote host's tmux server without mutating unrelated hosts

## ADDED Requirements

### Requirement: Tmux clipboard propagation configuration

The hub SHALL ensure `set-clipboard on` is configured on both local and remote tmux servers so OSC 52 clipboard updates propagate to attached clients. The hub SHALL check the current server option before modifying it to avoid spurious repaints, and SHALL degrade gracefully when an older remote tmux server does not support `set-clipboard`.

#### Scenario: Initial attachment enables set-clipboard

- **WHEN** a caller attaches to a local or remote tmux session on a server where `set-clipboard` is not `on`
- **THEN** the hub sets `set-option -s set-clipboard on` so OSC 52 clipboard output is enabled

#### Scenario: Subsequent attachment skips redundant set-clipboard update

- **WHEN** a caller attaches to a local or remote tmux session on a server where `set-clipboard` is already `on`
- **THEN** the hub does not re-issue `set-option -s set-clipboard`

#### Scenario: Older remote tmux server rejects set-clipboard

- **WHEN** a remote tmux server rejects `set-clipboard` during attachment
- **THEN** terminal attachment still succeeds without failing the session connection

### Requirement: Host-scoped terminal image staging

The hub SHALL expose an authenticated, host-scoped endpoint to stage bounded image payloads from a user's clipboard or drop action as temporary files on the target host (local temporary directory or remote SSH host via SFTP) with owner-only permissions (`0600`), and return the staged path on that host for insertion into the terminal.

#### Scenario: Stage pasted image on a remote SSH host

- **WHEN** an authenticated client submits a valid image payload to the remote host's terminal image staging endpoint
- **THEN** the hub writes a uniquely named temporary image file (`0600`) on the remote host via SFTP and returns its remote path

#### Scenario: Stage pasted image on the local host

- **WHEN** an authenticated client submits a valid image payload to the local host's terminal image staging endpoint
- **THEN** the hub writes a uniquely named temporary image file (`0600`) in the local temporary directory and returns its path

#### Scenario: Reject oversized or non-image payload

- **WHEN** an authenticated client submits an unsupported media type or a payload exceeding the configured size bound
- **THEN** the hub rejects the request with an explicit client error and creates no file on the target host
