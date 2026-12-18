# session-hub Specification

## Purpose
The session-hub capability is the server side of the product: it serves the browser client, authenticates callers, answers tmux session queries, applies session mutations, and bridges a browser connection to a live attached tmux session as a byte-faithful, correctly-sized terminal stream.

## Requirements

### Requirement: Session listing

The hub SHALL expose an operation that returns the tmux sessions currently present on the tmux server it manages. Each returned session SHALL carry at least its name, its window count, its attached state, and its creation time. Each returned session SHALL also carry a summary of its most representative pane, comprising that pane's window name, its title, the command currently running in it, and whether its window is the session's active window.

The representative pane SHALL be chosen by skipping panes that have exited and then preferring, in order: a pane that is both in the active window and active, then an active pane, then a pane in the active window, then any remaining live pane. Panes of equal rank SHALL be separated by the lowest window index and then the lowest pane index, so the choice is a function of server state rather than of the order in which tmux emits panes.

Window names, pane titles, and commands are free-form text. Every pane field in the tmux wire format SHALL be prefixed by the byte length tmux reports for that value, so field contents are never parsed as separators or record terminators. A newline, colon, or record-looking string inside a value SHALL remain part of that value and SHALL NOT create or shift a pane record. A malformed length frame SHALL stop parsing rather than be guessed at. Each free-form field SHALL be capped at 200 Unicode code points before it is returned, so that one pane cannot inflate every listing response, and the cap SHALL be applied at character boundaries rather than mid-character.

When no representative pane can be determined, or when the pane query fails, the hub SHALL still return the session list successfully with the summary absent for the affected sessions, rather than failing the listing.

#### Scenario: Sessions exist

- **WHEN** a caller requests the session list and the tmux server has one or more sessions
- **THEN** the hub returns one entry per session with its name, window count, attached state, and creation time

#### Scenario: Pane summary is present

- **WHEN** a caller requests the session list and a session has at least one live pane
- **THEN** that session's entry carries the representative pane's window name, title, current command, and whether that pane's window is the active one

#### Scenario: Represented pane selection

- **WHEN** a session has several live panes, one of them the active pane of the active window
- **THEN** the summary describes that pane rather than any other

#### Scenario: Equal-ranked panes

- **WHEN** a session has several live panes that rank equally, and tmux reports them in an arbitrary order
- **THEN** the summary describes the one in the lowest-numbered window, or in the lowest-numbered pane when they share a window, regardless of the order they were reported in

#### Scenario: Exited panes are ignored

- **WHEN** a session's only panes have exited
- **THEN** the session is still listed and its pane summary is absent

#### Scenario: Pane query fails

- **WHEN** the pane query fails while the session listing succeeds
- **THEN** the hub returns the session list with pane summaries absent rather than reporting the whole listing as failed

#### Scenario: Free-form window name and title

- **WHEN** a session's window name, pane title, or current command contains spaces or non-ASCII text
- **THEN** the hub reports those values as tmux gave them, without misattribution between fields

#### Scenario: A value carrying record syntax

- **WHEN** a value contains a newline, a colon, or text shaped like another pane record
- **THEN** the hub returns it as that field's content and does not create or shift a pane record

#### Scenario: Oversized pane field

- **WHEN** a pane's window name, title, or current command is longer than the length cap
- **THEN** the hub returns the value capped, cut at a character boundary, rather than returning it in full

#### Scenario: No sessions exist

- **WHEN** a caller requests the session list and the tmux server has no sessions
- **THEN** the hub returns an empty list and reports success, not an error

#### Scenario: No tmux server is running

- **WHEN** a caller requests the session list and no tmux server is running
- **THEN** the hub returns an empty list and reports success, treating "no server" as "no sessions"

#### Scenario: The tmux binary is unavailable

- **WHEN** a caller requests the session list and no tmux executable can be found
- **THEN** the hub returns an error identifying that tmux could not be found, distinguishable by the caller from an empty session list

### Requirement: Session creation

The hub SHALL expose an operation that creates a new detached tmux session. The caller MAY supply a name; when no name is supplied the hub SHALL generate a unique one. A created session SHALL start in the invoking user's home directory.

A caller-supplied name SHALL be valid when all of the following hold: it is non-empty; it is valid UTF-8 containing no control characters; it contains neither `:` nor `.` (which tmux's own name and target syntax reserves), neither `/` nor `\` (reserved path separators), nor `;` (reserved tmux command separator), nor full-width lookalikes `：`, `．`, and `；` (which render identically to the reserved characters); it has no leading or trailing whitespace; and it is at most 64 characters long, counted in code points. The hub SHALL accept any valid name, including names outside ASCII such as CJK text.

#### Scenario: Create with an explicit name

- **WHEN** a caller requests session creation with a name that is valid and not in use
- **THEN** the hub creates a detached session with that name and returns the created session's details

#### Scenario: Create with a non-ASCII name

- **WHEN** a caller requests session creation with a CJK name that satisfies the validity rules
- **THEN** the hub creates the session and subsequent session listings report that name verbatim

#### Scenario: Create without a name

- **WHEN** a caller requests session creation without supplying a name
- **THEN** the hub generates a unique name, creates the session, and returns the created session's details including the generated name

#### Scenario: Auto-generated name collides

- **WHEN** two nameless creations would resolve to the same generated name
- **THEN** the hub still creates two distinct uniquely-named sessions rather than reporting a name conflict

#### Scenario: Name already in use

- **WHEN** a caller requests session creation with a name that already exists
- **THEN** the hub does not create or modify any session and returns an error identifying the name as already in use

#### Scenario: Name is rejected

- **WHEN** a caller requests session creation with a name that contains a control character, `:`, `.`, `/`, `\`, `;` or full-width lookalikes, leading or trailing whitespace, or that exceeds 64 code points
- **THEN** the hub does not invoke tmux and returns a validation error naming the constraint that was violated

### Requirement: Session renaming

The hub SHALL expose an operation that renames an existing tmux session, subject to the same name validation as session creation.

#### Scenario: Rename succeeds

- **WHEN** a caller requests that an existing session be renamed to a valid, unused name
- **THEN** the hub renames the session and subsequent session listings report the new name

#### Scenario: Rename to a non-ASCII name

- **WHEN** a caller requests that an existing session be renamed to a CJK name that satisfies the validity rules
- **THEN** the hub renames the session and subsequent session listings report the new name verbatim

#### Scenario: Target session is absent

- **WHEN** a caller requests a rename of a session name that does not exist
- **THEN** the hub returns a not-found error and no session is modified

#### Scenario: New name is already in use

- **WHEN** a caller requests a rename to a name held by a different session
- **THEN** the hub returns an error identifying the conflict and no session is modified

### Requirement: Session termination

The hub SHALL expose an operation that terminates an existing tmux session, destroying its windows and panes.

#### Scenario: Kill succeeds

- **WHEN** a caller requests termination of an existing session
- **THEN** the hub terminates it and subsequent session listings omit it

#### Scenario: Target session is absent

- **WHEN** a caller requests termination of a session name that does not exist
- **THEN** the hub returns a not-found error

#### Scenario: Session has connected terminals

- **WHEN** a session is terminated while browser terminals are attached to it
- **THEN** each attached terminal is informed that its session ended and its connection is closed

### Requirement: Exact session targeting

The hub SHALL target tmux sessions by exact name. A caller-supplied name SHALL NOT be interpreted by tmux as a prefix, pattern, or partial match against other session names.

#### Scenario: A name is a prefix of another session's name

- **WHEN** sessions named `api` and `api-staging` both exist and a caller targets `api`
- **THEN** the operation applies to `api` only and never to `api-staging`

### Requirement: Shell-injection-safe tmux invocation

For local operations the hub SHALL invoke tmux by passing an argument vector directly to the operating system, never constructing a shell command. For remote SSH operations the hub SHALL encode every variable argument for the supported remote command shell so that it reaches tmux literally, without shell expansion or command injection. Unsupported remote command environments SHALL produce a compatibility error rather than use unverified command encoding.

#### Scenario: Name contains shell metacharacters

- **WHEN** a caller supplies a session name containing shell metacharacters such as '$', backticks, '&', or quotes
- **THEN** the name reaches tmux as one argument with no shell interpretation of it ever occurring

#### Scenario: Remote shell metacharacters

- **WHEN** a remote session name contains legal quotes, dollar signs, backticks or Unicode
- **THEN** the operation targets that exact name and executes no additional shell command

### Requirement: Terminal attachment

The hub SHALL expose a bidirectional streaming connection that attaches a caller to a named tmux session, forwarding the session's terminal output to the caller and the caller's input to the session.

#### Scenario: Attach to an existing session

- **WHEN** a caller opens a terminal connection for an existing session with an initial size
- **THEN** the hub attaches to that session at the requested size and begins forwarding its terminal output

#### Scenario: Attach to an absent session

- **WHEN** a caller opens a terminal connection for a session that does not exist
- **THEN** the hub reports the failure over the connection and closes it, without creating a session

#### Scenario: Multiple concurrent attachments

- **WHEN** two callers attach to the same session at the same time
- **THEN** both receive that session's output and either may send input, matching the behavior of two conventionally attached tmux clients

### Requirement: Byte-faithful terminal output

The hub SHALL forward terminal output to the caller exactly as produced, preserving every byte including escape sequences, color and attribute codes, and multi-byte character encodings. The hub SHALL NOT reinterpret, reflow, line-join, transcode, or strip terminal output.

#### Scenario: Colored and styled output

- **WHEN** a program in the attached session emits color and text-attribute escape sequences
- **THEN** the caller receives those sequences intact and the rendered terminal shows the same colors and attributes as a conventionally attached tmux client

#### Scenario: A multi-byte character is split across reads

- **WHEN** a multi-byte character's bytes arrive in two separate reads from the terminal
- **THEN** the hub forwards the bytes without alteration such that the caller reassembles the original character

#### Scenario: Full-screen application

- **WHEN** a full-screen terminal application runs in the attached session
- **THEN** the caller receives its cursor-positioning and screen-clearing sequences intact and renders it as a conventionally attached tmux client would

### Requirement: Terminal size negotiation

The hub SHALL apply a caller-supplied terminal size to the attached session's terminal at attach time, and SHALL apply subsequent size changes for the lifetime of the connection, so that tmux lays out its own content — including any splits it is displaying — to the caller's actual viewport.

#### Scenario: Initial size applied at attach

- **WHEN** a caller attaches with a given column and row count
- **THEN** the hub sets the attached terminal to that size before or as it begins streaming, and tmux wraps and lays out content to that size

#### Scenario: Caller resizes

- **WHEN** an attached caller reports a new column and row count
- **THEN** the hub applies the new size to the terminal and tmux reflows its content, including redistributing space among its own splits

#### Scenario: Size is out of range

- **WHEN** a caller reports a size whose dimensions are non-positive or implausibly large
- **THEN** the hub rejects that size, retains the last valid size, and keeps the connection usable

#### Scenario: Repaint after attach

- **WHEN** a caller attaches and the session's existing terminal size already equals the requested size
- **THEN** the hub still causes tmux to repaint the screen, so the caller is not left with a blank view waiting for the next output

#### Scenario: Two callers of differing sizes

- **WHEN** two callers are attached to one session with different viewport sizes
- **THEN** the session's layout follows the most recently active caller's size rather than being constrained to the smallest attached size

### Requirement: Authenticated access

The hub SHALL require every caller to present valid credentials before it will list, create, rename, or terminate sessions, or attach a terminal. The hub SHALL NOT expose any tmux state or accept any tmux operation from an unauthenticated caller.

#### Scenario: Missing or invalid credentials

- **WHEN** a caller invokes any session operation without credentials, or with credentials that do not match
- **THEN** the hub refuses the operation with an authentication error and performs no tmux invocation

#### Scenario: Credential comparison

- **WHEN** the hub compares a presented credential against the expected value
- **THEN** the comparison is performed in a way that does not reveal the expected value through timing differences

#### Scenario: No credential is configured

- **WHEN** the hub starts without a credential configured
- **THEN** it either generates one and surfaces it to the operator, or refuses to start — it never serves unauthenticated callers

### Requirement: Startup credential disclosure

The hub SHALL print its effective access credential to the operator at startup, whether the credential was generated by the hub or loaded from YAML or the environment, so the operator can always authenticate a browser client. The startup output SHALL also state the address the browser should open.

#### Scenario: Credential comes from the environment

- **WHEN** the hub starts with a credential provided in its environment
- **THEN** it prints that credential in its startup output before serving requests

#### Scenario: Credential is generated

- **WHEN** the hub starts without a credential provided
- **THEN** it generates one and prints it in its startup output before serving requests

#### Scenario: Startup output names the listen address

- **WHEN** the hub starts
- **THEN** its startup output includes the address on which it is listening

#### Scenario: Credential comes from YAML

- **WHEN** the effective credential is provided by YAML without an environment override
- **THEN** startup output prints that credential and identifies its source as YAML

### Requirement: Terminal connection authorization by single-use ticket

The hub SHALL authorize terminal attachment using a short-lived, single-use ticket bound to the specific host, connection-configuration revision and session being attached, issued only to an already-authenticated caller. Long-lived credentials SHALL NOT be required or accepted in the terminal connection's address.

#### Scenario: Ticket is redeemed

- **WHEN** an authenticated caller requests a ticket for a session and opens a terminal connection presenting it
- **THEN** the hub authorizes the attachment and invalidates the ticket

#### Scenario: Ticket is reused

- **WHEN** a caller presents a ticket that has already been redeemed
- **THEN** the hub refuses the connection

#### Scenario: Ticket has expired

- **WHEN** a caller presents a ticket issued longer ago than its lifetime allows
- **THEN** the hub refuses the connection

#### Scenario: Ticket is presented for a different session

- **WHEN** a caller presents a ticket that was issued for one session while attaching to another
- **THEN** the hub refuses the connection

#### Scenario: Same session name on another host

- **WHEN** a ticket issued for host A session dev is presented for host B session dev
- **THEN** the attachment is refused and the ticket cannot be reused

#### Scenario: Host configuration superseded

- **WHEN** a ticket is presented after its host connection configuration changed or the host was removed
- **THEN** the attachment is refused without connecting with either the old or new configuration

### Requirement: Cross-origin connection rejection

The hub SHALL reject terminal connections whose declared origin is not authorized by its effective origin policy, so that a page on an unrelated site cannot open a terminal on the user's behalf. With the effective `websocket.origin` empty, the hub SHALL authorize browser HTTP and HTTPS origins whose host and port match the request Host, comparing the host-and-port strings case-insensitively, independently of the listening address and backend transport scheme. This default policy SHALL NOT infer a public host from forwarded headers.

With a non-empty effective `websocket.origin`, the hub SHALL require every non-empty declared Origin to equal the configured value exactly. This explicit policy SHALL take precedence over request-host matching and SHALL permit the configured origin when a reverse proxy forwards a different Host. In either mode, an absent or empty Origin SHALL remain compatible with non-browser clients. Origin acceptance SHALL NOT replace the existing session-bound single-use ticket authorization.

For an otherwise valid WebSocket upgrade request to a supported terminal route, origin rejection SHALL return HTTP 403 before upgrading the connection, redeeming its ticket, or attaching to a session.

#### Scenario: Foreign origin

- **WHEN** a terminal connection arrives declaring an origin the effective policy does not authorize
- **THEN** the hub returns HTTP 403 before upgrading or attaching to any session
- **AND** a valid ticket supplied with the rejected request remains unconsumed

#### Scenario: Wildcard listening address

- **WHEN** the hub is configured to listen on `0.0.0.0:7690` with no explicit origin and a browser uses the actual server IP and port for both Origin and request Host with a valid ticket for an existing session
- **THEN** the hub accepts the connection and attaches to that session, emitting the terminal ready message

#### Scenario: IPv6 and hostname matching

- **WHEN** no explicit origin is configured and a valid browser origin's host-and-port equals request Host case-insensitively, including bracketed IPv6 addresses
- **THEN** origin validation permits the connection subject to ticket authorization

#### Scenario: Different port

- **WHEN** no explicit origin is configured and Origin specifies the same hostname but a different port from request Host
- **THEN** the hub rejects the origin with HTTP 403

#### Scenario: TLS termination with preserved Host

- **WHEN** no explicit origin is configured and an HTTPS browser origin matches the public Host preserved by a proxy forwarding HTTP to the hub
- **THEN** origin validation permits the connection subject to ticket authorization

#### Scenario: Forwarded headers do not authorize a foreign origin

- **WHEN** no explicit origin is configured and a foreign Origin matches a forwarded-host header but not request Host
- **THEN** the hub rejects the origin with HTTP 403

#### Scenario: Explicit origin with rewritten Host

- **WHEN** Origin exactly equals the configured public origin and a proxy forwards a different internal Host
- **THEN** origin validation permits the connection subject to ticket authorization

#### Scenario: Explicit origin overrides request-host matching

- **WHEN** an explicit origin is configured and a different declared Origin matches request Host
- **THEN** the hub rejects the origin with HTTP 403

#### Scenario: Explicit origin includes the scheme

- **WHEN** the configured origin uses HTTPS and the declared origin differs only by using HTTP
- **THEN** the hub rejects the origin with HTTP 403

#### Scenario: Originless client

- **WHEN** a client omits Origin or supplies an empty Origin under either policy
- **THEN** origin validation permits the connection subject to ticket authorization

#### Scenario: Opaque or unparseable origin under the default policy

- **WHEN** no explicit origin is configured and a client declares `null` or an origin that cannot be parsed as a URL
- **THEN** the hub rejects the origin with HTTP 403

#### Scenario: Allowed origin does not authorize a terminal

- **WHEN** a client passes origin validation but supplies a missing, expired, reused, or wrong-session ticket
- **THEN** the hub refuses terminal attachment and starts no PTY for that request

#### Scenario: YAML origin and environment override

- **WHEN** YAML configures an origin and VISUAL_TMUX_CLIENT_ORIGIN is present
- **THEN** the environment value determines the effective policy, including an empty value selecting request-host matching

### Requirement: Output backpressure

The hub SHALL avoid unbounded memory growth when a caller consumes terminal output more slowly than the session produces it, by pausing its reading of session output while the caller is behind and resuming once the caller has caught up.

#### Scenario: Caller falls behind

- **WHEN** the volume of undelivered output for a caller exceeds the hub's threshold
- **THEN** the hub stops reading further session output until the backlog drains, rather than buffering without limit

#### Scenario: Caller catches up

- **WHEN** a previously-behind caller's backlog drains below the resume threshold
- **THEN** the hub resumes reading session output and delivery continues

### Requirement: Bounded pre-ready output staging

The hub SHALL retain terminal output produced before the caller's connection is ready to receive it, up to a fixed bound, and deliver it once the connection is ready. When the bound is exceeded the hub SHALL discard the oldest retained output, and SHALL do so in whole output units so that no partial escape sequence or partial multi-byte character is ever delivered.

#### Scenario: Output arrives before ready

- **WHEN** the session produces output between attachment and the connection becoming ready
- **THEN** that output is delivered to the caller once the connection is ready, in the order produced

#### Scenario: Staged output exceeds the bound

- **WHEN** more output accumulates before ready than the bound permits
- **THEN** the hub discards whole oldest units to stay within the bound and never delivers a truncated escape sequence or truncated character

### Requirement: Session end notification

The hub SHALL inform an attached caller when its session ends or its attachment terminates, distinguishing an ordinary end from a failure.

#### Scenario: Session is terminated

- **WHEN** the attached session is terminated
- **THEN** the hub informs the caller that the session ended and closes the connection

#### Scenario: Attachment fails

- **WHEN** the attachment fails after being established, for a reason other than the session ending normally
- **THEN** the hub informs the caller of the failure in a way the caller can distinguish from a normal end, and closes the connection signalling that a retry is appropriate

### Requirement: Secret isolation from session processes

The hub SHALL NOT expose its own credentials or configuration secrets in the environment of any process it starts for a terminal attachment.

#### Scenario: Attached session inspects its environment

- **WHEN** a program running in an attached session reads its environment
- **THEN** it finds none of the hub's credentials or secrets

### Requirement: Loopback-by-default network exposure

The hub SHALL bind to the loopback interface unless explicitly configured otherwise, so that installing it does not expose a terminal to the local network by default.

#### Scenario: Default start

- **WHEN** the hub starts with no network binding configured
- **THEN** it accepts connections only from the local machine

### Requirement: Graceful shutdown

The hub SHALL shut down in bounded time on an operating-system termination signal, closing caller connections and terminating the processes it started for attachments, without leaving them orphaned.

#### Scenario: Termination signal with active attachments

- **WHEN** the hub receives a termination signal while terminals are attached
- **THEN** it closes those connections, terminates the processes it started for them, and exits within a bounded time even if a component fails to close

### Requirement: tmux session persistence across hub restarts

The hub SHALL NOT own the lifetime of tmux sessions. Sessions SHALL survive hub restarts and caller disconnections, and remain listable and attachable afterwards.

#### Scenario: Hub restarts

- **WHEN** the hub is stopped and started again while tmux sessions exist
- **THEN** those sessions are still present, listable, and attachable, with their contents intact

### Requirement: Mouse and scroll support configuration

The hub SHALL ensure that the tmux server is configured with mouse support enabled (`mouse on`), so that attached terminal clients receive terminal mouse reporting sequences and can scroll through session scrollback history using mouse wheel and trackpad gestures. The hub SHALL verify whether mouse support is already active before issuing option modification commands to prevent spurious client repaints and unintended activity triggers.

#### Scenario: Initial attachment configures mouse on

- **WHEN** a caller attaches to a tmux session on a server where mouse support is not yet active
- **THEN** the hub sets the global mouse option to on (`set-option -g mouse on`) and terminal mouse reporting is activated

#### Scenario: Subsequent attachment does not trigger spurious repaints

- **WHEN** a caller attaches to a tmux session on a server where mouse support is already active
- **THEN** the hub does not re-issue the `set-option` command and existing clients are not repainted

#### Scenario: Session creation configures mouse on

- **WHEN** a session is created via the hub API
- **THEN** the hub ensures the global mouse option is enabled on the tmux server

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

### Requirement: SSH terminal lifecycle

Remote terminals SHALL provide byte-faithful duplex input/output, initial and subsequent PTY sizing, bounded backpressure, and distinguish remote session exit from transport failure. Disconnect, host removal and Hub shutdown SHALL release attachments without terminating remote tmux sessions. Reconnection SHALL create a fresh attachment to the same host/session and SHALL NOT replay past input.

#### Scenario: Resize remote terminal
- **WHEN** an attached browser terminal changes dimensions
- **THEN** the remote PTY receives the final dimensions and tmux renders to that size

#### Scenario: Disconnect and reconnect
- **WHEN** the browser connection drops while the remote session is running
- **THEN** the attachment is closed, the tmux session survives and a later connection can reattach without repeating old input

#### Scenario: SSH transport ends without exit status
- **WHEN** SSH is lost before a remote exit result is received
- **THEN** the hub reports a connection failure rather than claiming the session terminated


### Requirement: Event-driven resume from output backpressure

When terminal output reading pauses because undelivered output reached the high-water threshold, the hub SHALL resume reading promptly as soon as queued output drains below the low-water threshold rather than waiting for a periodic polling timer, avoiding periodic output stalls under sustained throughput.

#### Scenario: High-throughput stream resumes without polling delay

- **WHEN** a session produces sustained output that crosses the backpressure high-water mark and the client drains the queue below the low-water mark
- **THEN** the hub immediately wakes the output reader to continue streaming without introducing periodic timer-interval stall spikes

### Requirement: Pane record framing

The hub SHALL return each tmux session together with a summary of its representative live pane. Pane fields SHALL be transported from tmux with each value prefixed by its byte length, so free-form values are never parsed as field separators or record terminators. A newline, colon, or string shaped like another pane record inside a session name, window name, title, or current command SHALL remain part of that field and SHALL NOT create or shift a record. A malformed frame SHALL stop parsing rather than be guessed at.

#### Scenario: Pane field contains record syntax

- **WHEN** a pane field contains a newline followed by text shaped like a complete record for another session
- **THEN** the parser returns the text inside the original field and creates no record for the named session

#### Scenario: Malformed pane frame

- **WHEN** tmux output does not contain the number of bytes its field prefix declares
- **THEN** the parser stops without attributing the remaining bytes to any pane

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
