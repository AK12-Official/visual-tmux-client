# web-session-manager Specification

## Purpose
The web-session-manager capability is the browser client: it lists the tmux sessions on the connected machine, offers create, rename, and terminate actions, and renders one attached session as a correctly-sized interactive terminal with clear connection-state feedback and reliable reconnection.

## Requirements

### Requirement: Session list view

The client SHALL present the available tmux sessions, showing for each its name. The list SHALL also show a subtitle beneath each session's name derived from that session's representative pane, so a user can tell what a session is running without attaching to it. The list SHALL reflect server-side changes without the user having to trigger a refresh.

A row SHALL show only its name and, when one is available, its subtitle. Window count and attached state SHALL NOT be shown on the row, and SHALL NOT be announced as part of the row either: the row's accessible name SHALL describe what the row actually displays, so that a screen-reader user is not told something a sighted user cannot see.

The subtitle SHALL be taken from the first of these that is non-empty: the window name — suffixed with an asterisk when the window is active — followed by `: ` and the pane title when a title is present; otherwise the window name and that asterisk on their own; otherwise the command currently running in the pane. When none is available the client SHALL omit the subtitle entirely rather than showing an empty or placeholder line. A subtitle SHALL NOT be shown for a session whose summary is absent, and its absence SHALL NOT be presented as an error. Session names are user-controlled, so the subtitle lookup SHALL treat them as opaque and SHALL NOT resolve a name such as `constructor` or `__proto__` to anything but that session's own subtitle.

The subtitle is supplementary: the session name and the actions available on the row SHALL remain present and usable whether or not a subtitle is shown.

#### Scenario: Sessions exist

- **WHEN** the client loads and sessions are available
- **THEN** it lists each session by name, with a subtitle beneath it when one is available

#### Scenario: Row content

- **WHEN** a session is listed
- **THEN** its row shows its name and, when available, its subtitle, and neither shows nor announces its window count or attached state

#### Scenario: Subtitle shows the window and title

- **WHEN** a session's representative pane has a window name and a non-empty pane title
- **THEN** the client shows `window: title` beneath the session name, marking the window name when that window is active

#### Scenario: Subtitle falls back to the window name

- **WHEN** a session's representative pane has a window name but no title
- **THEN** the client shows the window name as the subtitle, marked when that window is active

#### Scenario: Subtitle falls back to the running command

- **WHEN** a session's representative pane has neither a window name nor a title, but a current command
- **THEN** the client shows the command as the subtitle

#### Scenario: Subtitle is absent

- **WHEN** a session's pane summary is absent, or all of its components are empty
- **THEN** the client renders the row without a subtitle and without an empty line

#### Scenario: A session is named like a runtime object member

- **WHEN** a session's name is `constructor`, `toString`, `valueOf`, or `__proto__`
- **THEN** its row shows that session's own subtitle or none at all, and never a value inherited from the language runtime

#### Scenario: Subtitle is supplementary

- **WHEN** a session has a subtitle
- **THEN** its name and the row's actions remain available as before

#### Scenario: Subtitle updates without a manual refresh

- **WHEN** the command running in a session changes
- **THEN** the client's subtitle reflects the new value on its next poll without the user taking any action

#### Scenario: No sessions exist

- **WHEN** the client loads and no sessions are available
- **THEN** it shows an explanatory empty state offering session creation, not an error

#### Scenario: A session is created or removed externally

- **WHEN** a session is created or terminated outside the client
- **THEN** the client's list reflects that change without the user taking any action

#### Scenario: Listing fails

- **WHEN** the session list cannot be retrieved
- **THEN** the client shows the reason and offers a retry, without displaying a stale list as if current

### Requirement: Session ordering

The client SHALL offer a default ordering mode and a manual ordering mode. In manual mode the user SHALL be able to reorder sessions and pin sessions to the top. The active mode, the manual order, and the pins SHALL persist across page reloads. In default mode the ordering SHALL follow the server's listing.

#### Scenario: Enabling manual ordering

- **WHEN** the user switches to manual ordering
- **THEN** sessions appear in the user's saved order, with pinned sessions ahead of unpinned ones

#### Scenario: Reordering

- **WHEN** the user moves a session to a new position in manual mode
- **THEN** the list reflects the new position immediately and after a page reload

#### Scenario: Pinning

- **WHEN** the user pins a session in manual mode
- **THEN** the session moves to the front and remains there across page reloads until unpinned

#### Scenario: A new session appears during manual ordering

- **WHEN** a session is created while manual ordering is active
- **THEN** it appears in the list without disturbing the saved positions of the existing sessions

### Requirement: Session activity indication

The client SHALL indicate when a session's terminal has recently produced output. A session other than the currently viewed one SHALL be visually highlighted on its list card while it has recent output, and that highlight SHALL fade shortly after its output stops. The viewed session's activity SHALL be indicated by distinct means — in the terminal header and in the browser tab title — so that activity is noticeable even when the browser tab is not the visible one.

#### Scenario: A background session produces output

- **WHEN** a session other than the viewed one produces terminal output
- **THEN** its list card shows a visually distinct highlight

#### Scenario: The highlight decays

- **WHEN** a highlighted session stops producing output
- **THEN** its card highlight fades within a few seconds

#### Scenario: The viewed session produces output

- **WHEN** the viewed session produces terminal output
- **THEN** the terminal header shows an activity indicator and the browser tab title is marked, and both clear when output stops

#### Scenario: The browser tab is backgrounded

- **WHEN** the client's browser tab is not the active tab and the viewed session produces output
- **THEN** the browser tab title alone still signals the activity

### Requirement: Collapsible session sidebar

The client SHALL let the user collapse the session sidebar to a narrow form and expand it again, with the terminal area using the freed space. The collapsed or expanded state SHALL persist across page reloads.

#### Scenario: Collapsing and expanding

- **WHEN** the user toggles the sidebar
- **THEN** it collapses to a narrow form or expands back, and the terminal area resizes accordingly

#### Scenario: The state persists

- **WHEN** the page is reloaded
- **THEN** the sidebar is in the collapsed or expanded state the user last chose

### Requirement: Session creation, renaming, and termination

The client SHALL let the user create a session with a single action that requires no name — the session is created with a server-generated default name, and renaming remains the way to change it afterward. The client SHALL let the user rename an existing session and terminate a session. Termination SHALL require explicit confirmation. Failures SHALL be surfaced with the reason.

#### Scenario: Create with a name

- **WHEN** the user activates session creation and then renames the new session to a chosen name
- **THEN** the session appears in the list under that name

#### Scenario: Create without a name

- **WHEN** the user activates session creation
- **THEN** the client requests creation without a name and the resulting server-named session appears in the list once created

#### Scenario: Rename

- **WHEN** the user renames a session to a new name
- **THEN** the client requests the rename and the list reflects the new name once applied

#### Scenario: Terminate is confirmed

- **WHEN** the user requests termination and confirms it
- **THEN** the client requests termination and the session leaves the list once removed

#### Scenario: Terminate is not confirmed

- **WHEN** the user requests termination and dismisses the confirmation
- **THEN** no termination is requested and the session remains

#### Scenario: An action fails

- **WHEN** a create, rename, or terminate request fails
- **THEN** the client shows the failure reason and leaves the list consistent with actual server state

### Requirement: Batch session termination

The client SHALL let the user select multiple sessions and terminate all of the selected ones in a single confirmed action.

#### Scenario: Multi-select and terminate

- **WHEN** the user selects several sessions and confirms bulk termination
- **THEN** each selected session is terminated and leaves the list, and unselected sessions are untouched

#### Scenario: Partial failure

- **WHEN** some terminations within a bulk action fail
- **THEN** the client reports which sessions failed and leaves the list consistent with actual server state

### Requirement: Terminal view

The client SHALL render an attached session as a single interactive terminal that displays the session's output and sends the user's keyboard input to it, without the client positioning or subdividing the session's contents.

#### Scenario: Output renders

- **WHEN** the attached session produces output
- **THEN** the terminal displays it, including colors, text attributes, and full-screen application rendering

#### Scenario: Typing reaches the session

- **WHEN** the user types while the terminal is focused
- **THEN** the program running in the session receives that input, including control characters and escape sequences for keys such as arrows

#### Scenario: Pasting reaches the session

- **WHEN** the user pastes text into the focused terminal
- **THEN** the pasted content is delivered to the session

#### Scenario: tmux draws its own splits

- **WHEN** the attached session has its own tmux splits
- **THEN** they appear as tmux renders them inside the single terminal view, and the client does not attempt to lay them out itself

### Requirement: Viewport-accurate terminal sizing

The client SHALL report the terminal's actual character grid dimensions to the server on attach and whenever they change, so the session's content is laid out to what the user can actually see. Reported dimensions SHALL be derived from measurement of the rendered terminal, never assumed.

#### Scenario: Initial size on attach

- **WHEN** the client attaches a session
- **THEN** it reports the measured column and row count of the rendered terminal, and the session's content wraps to the visible width with no truncated or wrapped-early lines

#### Scenario: Window is resized

- **WHEN** the browser window or terminal container is resized
- **THEN** the client re-measures, reports the new dimensions, and the content reflows to the new size

#### Scenario: Rapid resizing

- **WHEN** the user drags the window edge, producing a continuous stream of size changes
- **THEN** the client limits how often it reports, and the size it reports last matches the final dimensions

#### Scenario: Container is not measurable

- **WHEN** a size measurement is attempted while the terminal container has no renderable dimensions
- **THEN** the client skips that measurement without error and reports once dimensions are available

### Requirement: Connection state feedback

The client SHALL show the user the terminal connection's current state, distinguishing connecting, connected, reconnecting, and terminated. A terminated session SHALL be visually distinct from a dropped connection that is being retried. When a terminal connection ends, the client SHALL distinguish the case where the underlying session still exists (for example, after the user detached) from the case where the session is gone, and SHALL offer an explicit re-attachment action in the former case.

#### Scenario: Connecting

- **WHEN** a terminal connection is being established
- **THEN** the client indicates it is connecting, without showing a failure

#### Scenario: Connection drops

- **WHEN** an established terminal connection drops unexpectedly
- **THEN** the client indicates it is reconnecting and shows that retries are in progress

#### Scenario: Session ended

- **WHEN** the server reports the attached session has ended
- **THEN** the client shows that the session ended and does not present it as a recoverable connection problem

#### Scenario: Detached but session alive

- **WHEN** the terminal connection ends because the user detached, and the session still exists
- **THEN** the client indicates the session is detached and offers an explicit action to re-attach it

#### Scenario: Attachment refused

- **WHEN** the server refuses the attachment
- **THEN** the client shows the reason and does not silently retry indefinitely

### Requirement: Terminal reconnection

The client SHALL automatically attempt to restore a terminal connection that dropped unexpectedly, spacing successive attempts by an increasing delay up to a bound. It SHALL NOT automatically retry when the server indicated the session ended or the attachment was refused. When a terminal connection has ended and its session still exists, the client SHALL offer the user an explicit action that builds a fresh attachment to that session without reloading the page. Only the most recent attempt SHALL be allowed to take effect.

#### Scenario: Reconnect succeeds

- **WHEN** a dropped connection is re-established
- **THEN** the terminal resumes showing live output and accepting input, without the user re-navigating

#### Scenario: Repeated failures

- **WHEN** reconnection attempts keep failing
- **THEN** the delay between attempts increases up to a bound rather than retrying without pause

#### Scenario: Session ended

- **WHEN** the connection closed because the session ended
- **THEN** the client does not attempt to reconnect automatically

#### Scenario: User re-attaches after detaching

- **WHEN** the user detached from a session and activates the offered re-attach action
- **THEN** the client builds a new terminal connection to that session and live output resumes without a page reload

#### Scenario: A stale attempt completes late

- **WHEN** an earlier connection attempt completes after a newer one has already been started
- **THEN** the stale attempt is discarded and does not replace the current connection

### Requirement: Terminal header controls

The client SHALL present a header above the attached terminal that identifies the session by name and its connection state, and offers font-size decrease and increase, fullscreen, and close actions. Closing SHALL return the user to the session-selection state without terminating the session. Font-size changes SHALL take effect immediately, trigger a re-fit of the terminal grid, and persist across page reloads. Fullscreen SHALL use the browser's fullscreen facility for the terminal area and re-negotiate the terminal size on both entering and leaving.

#### Scenario: The header identifies the session

- **WHEN** a session is selected
- **THEN** the terminal header shows that session's name and its current connection state

#### Scenario: Changing the font size

- **WHEN** the user increases or decreases the font size
- **THEN** the terminal re-renders at the new size, reports the re-measured grid dimensions, and the choice persists across page reloads

#### Scenario: Entering fullscreen

- **WHEN** the user enters fullscreen
- **THEN** the terminal area fills the screen and its grid is re-negotiated for the new size; leaving fullscreen restores the previous layout and size

#### Scenario: Closing the terminal panel

- **WHEN** the user closes the terminal panel
- **THEN** the session-selection state is shown and the session remains alive and listed

### Requirement: Terminal text copy

The client SHALL let the user select terminal text with the mouse (using `Shift`-drag on both macOS and Linux when terminal mouse reporting is active) and copy it, without that selection being consumed by the session as mouse input. `Option`-drag on macOS SHALL NOT be required or used to force local selection. Copying SHALL NOT interfere with sending an interrupt to the session when no selection exists.

#### Scenario: Select and copy

- **WHEN** the user selects terminal text (using `Shift`-drag on macOS or Linux when mouse reporting is active) and issues the copy command
- **THEN** the selected text is placed on the system clipboard

#### Scenario: Option-drag on macOS does not force local selection

- **WHEN** mouse reporting is active on macOS and the user holds `Option` and drags
- **THEN** local terminal text selection is not forced by `Option`-drag

#### Scenario: Copy shortcut with no selection

- **WHEN** the user issues the copy shortcut with nothing selected
- **THEN** the corresponding control character is sent to the session instead of a copy being performed

#### Scenario: Clipboard write is blocked

- **WHEN** the browser refuses the clipboard write
- **THEN** the client tells the user the copy did not happen rather than indicating success

### Requirement: Terminal session scrolling

The client SHALL support scrolling up and down through session context and history using mouse wheel and trackpad gestures when session output exceeds the viewport height.

#### Scenario: Scrolling up into session history

- **WHEN** the user scrolls the mouse wheel or swipes up on the trackpad over an attached terminal whose output exceeds the viewport
- **THEN** mouse scroll events are forwarded to the session and the view scrolls upward through earlier context and history

#### Scenario: Scrolling down to the bottom

- **WHEN** the user scrolls downward while reviewing session history and reaches the bottom
- **THEN** the view returns to the active command line prompt without requiring manual exit keys

#### Scenario: Text copying remains functional

- **WHEN** mouse support is active and the user selects text using `Shift`-drag on any supported platform and issues copy
- **THEN** the selected text is placed on the system clipboard

### Requirement: Credential entry and session persistence

The client SHALL prompt for the server credential when it does not have a valid one, retain it across page reloads so the user need not re-enter it each visit, and return to the prompt when the server rejects it. The client SHALL NOT enter the main view until the submitted credential has been accepted by the server, and SHALL reject at the prompt — without storing it — a credential that cannot be sent in an HTTP header.

#### Scenario: No credential held

- **WHEN** the client loads without a stored credential
- **THEN** it prompts for one and does not display a session list until authenticated

#### Scenario: An invalid credential is submitted

- **WHEN** the user submits a credential the server rejects
- **THEN** the client stays on the credential prompt, states that authentication failed, and does not enter the main view

#### Scenario: A credential that cannot be sent in a header is submitted

- **WHEN** the user submits a credential containing characters that cannot appear in an HTTP header value, such as full-width IME characters
- **THEN** the client rejects it at the prompt with an explanatory message and stores nothing

#### Scenario: Credential is rejected

- **WHEN** a stored credential is rejected by the server
- **THEN** the client discards it, prompts again, and states that authentication failed

#### Scenario: Page is reloaded

- **WHEN** the user reloads the page while holding a valid credential
- **THEN** the client authenticates without prompting again

### Requirement: Long-lived credentials absent from addresses

The client SHALL NOT place long-lived credentials in any URL, including the terminal connection's address, so credentials are not recorded in browser history, server logs, or proxy logs.

#### Scenario: Opening a terminal

- **WHEN** the client opens a terminal connection
- **THEN** the address it uses contains no long-lived credential, only a short-lived single-use authorization

### Requirement: Browser runtime configuration bootstrap

The client SHALL retrieve and validate public runtime configuration before starting session polling or creating a terminal. It SHALL use the configured polling, activity, resize, reconnect, scrollback and font parameters without requiring a frontend rebuild. If configuration cannot be loaded or is invalid, it SHALL show a recoverable initialization error with a retry action and SHALL NOT silently use independent hard-coded runtime defaults. A successful retry SHALL initialize exactly once without duplicate timers or attachments. Reloading the page SHALL fetch configuration again.

#### Scenario: Changed server settings
- **WHEN** the hub restarts with changed browser settings and the page is reloaded
- **THEN** subsequent polling and terminal creation use those settings from the same embedded frontend build

#### Scenario: Configuration unavailable
- **WHEN** the configuration request fails or returns an unsupported version or malformed settings
- **THEN** the page shows an initialization error and retry action, and no polling or attachment starts

#### Scenario: Retry succeeds
- **WHEN** initialization failed and a subsequent retry loads valid settings
- **THEN** initialization proceeds once and the normal credential flow is available

### Requirement: Configured terminal font preferences

The client SHALL use the configured font default when no valid persisted font preference exists. A persisted integer preference SHALL take precedence within the configured minimum and maximum; out-of-range preferences SHALL be clamped and the corrected value persisted. Font controls SHALL respect those bounds while preserving immediate re-fit and persistence.

#### Scenario: Fresh browser
- **WHEN** no valid font preference exists
- **THEN** the configured default is used

#### Scenario: Valid personal preference
- **WHEN** a stored font size differs from the server default but is within its bounds
- **THEN** the stored size is used

#### Scenario: Server narrows range
- **WHEN** the stored size lies outside the newly loaded range
- **THEN** it is clamped to the nearest bound and saved before rendering terminals

### Requirement: Web host administration and selection

After central authentication the browser SHALL offer host listing, addition, editing, capability testing, default selection and confirmed removal for both local and SSH connections. Common metadata controls SHALL behave consistently; connection-specific fields and explicit trust confirmation SHALL be shown only when applicable. Management controls SHALL NOT be hidden solely because a host uses local execution. Forms SHALL support password and private-key authentication with optional passphrase, without retrieving saved secrets. The workspace SHALL identify the selected host in session, terminal and file contexts. Batch session termination SHALL operate within the selected host and confirmations SHALL identify that host.

#### Scenario: Add remote host
- **WHEN** an administrator supplies host details, confirms its observed fingerprint and passes authentication
- **THEN** the host can be saved and selected for session and file operations without installing a remote agent

#### Scenario: Remove host with unsaved files
- **WHEN** the user removes a host with unsaved editor content
- **THEN** the browser warns before discarding those drafts and explains that removing the host does not terminate its tmux sessions

#### Scenario: Edit and remove local host
- **WHEN** the administrator opens local host management
- **THEN** rename, capability test, set-default and confirmed removal are available without SSH settings

#### Scenario: Capability rendering
- **WHEN** a capability response reports unavailable or not-applicable
- **THEN** the browser displays that state accurately rather than treating a response object as success

### Requirement: Host-qualified workspace state

Sessions, terminal connections, activity, ordering and pins SHALL be scoped by host and session identity. File state SHALL include host identity and connection revision. Host switching SHALL preserve unsaved content and SHALL NOT redirect input or saves. Late responses from another host or an obsolete revision SHALL NOT overwrite current state. Legacy saved ordering SHALL migrate once to the local host only.

#### Scenario: Duplicate session names
- **WHEN** A and B both have dev and A's dev produces output
- **THEN** only A's dev activity and connection state change

#### Scenario: Late list response
- **WHEN** A's list response arrives after the user selects B
- **THEN** it does not replace B's visible session list

#### Scenario: Old ordering preference
- **WHEN** a browser with pre-multi-host pins opens the new version
- **THEN** those pins apply to local sessions only and migration does not overwrite later edits

### Requirement: Host failures preserve workspace intent

Failed host polls SHALL NOT be treated as successful empty lists or cause panels and dirty editors to be discarded. Cached results SHALL be marked stale. Remote authentication or server-trust errors SHALL stop automatic authentication retries for that condition and offer host repair without clearing the central login. Uncertain mutations SHALL be shown as uncertain, without automatically retrying them or reporting success.

#### Scenario: Offline host with open files
- **WHEN** a host becomes unreachable
- **THEN** its cached state is visibly stale, its edits remain available and other hosts remain usable

#### Scenario: Host replaced through another browser
- **WHEN** a host revision changes or is removed while an editor is open
- **THEN** the browser retains drafts but blocks saving with the old revision until the user resolves the change

#### Scenario: Remote authentication fails
- **WHEN** a host rejects its SSH credentials
- **THEN** the browser offers editing that host's credentials and does not return to the central login prompt

### Requirement: Explicit host selection and empty registry

After authenticating and loading hosts/settings, the browser SHALL restore a still-registered recent host, otherwise select a registered default, otherwise present host selection. A successful empty list SHALL show an add-host state without issuing session, file or terminal requests. Fetch failure SHALL show a recoverable error without synthesizing local registration. Host unavailability SHALL NOT automatically select another host. Removal of the active host during use SHALL stop target operations, preserve dirty drafts for recovery and require explicit selection of another host; it SHALL NOT use startup fallback. Stale responses SHALL NOT repopulate removed-host state.

#### Scenario: Recent host precedes default
- **WHEN** the browser remembers registered host A while B is the default
- **THEN** startup selects A

#### Scenario: Recent host is absent
- **WHEN** the remembered host is absent and a registered default exists
- **THEN** startup selects that default

#### Scenario: No valid preference
- **WHEN** neither a registered recent host nor a registered default exists
- **THEN** the browser presents host selection without guessing a target

#### Scenario: Empty registry
- **WHEN** the server returns no registered hosts
- **THEN** the browser offers adding a host and sends no target operations

#### Scenario: Host listing fails
- **WHEN** authenticated host discovery fails
- **THEN** the browser offers retry and does not fabricate a local host or treat the failure as an empty success

#### Scenario: Active host removed elsewhere
- **WHEN** another browser removes the active host while an editor is dirty
- **THEN** input and saves to that target stop, drafts remain recoverable and another host is selected only by explicit user action

### Requirement: Authentication handling follows error origin

Central authentication rejection SHALL return the browser to the login flow regardless of selected connection type. Host credential, trust and availability errors SHALL remain scoped to that host and preserve central login. The browser SHALL classify these failures using structured error codes/source rather than host IDs or message substrings.

#### Scenario: Central token expires on an SSH host page
- **WHEN** the Hub rejects the browser token while an SSH host is selected
- **THEN** the browser clears the rejected central credential and requests login rather than advising SSH credential repair

#### Scenario: SSH credential rejected
- **WHEN** the central token is valid and SSH authentication fails
- **THEN** the browser offers host repair, keeps central login and leaves other hosts usable


### Requirement: Bounded terminal panel retention and retirement cleanup

The client SHALL cap the number of concurrently retained live terminal panels using least-recently-used eviction. When a session is terminated, pruned, or evicted, or when its host is removed or changes connection revision, the client SHALL fully tear down that panel's UI instance, terminal buffer, WebSocket connection, and event listeners so retired sessions do not accumulate over time.

#### Scenario: Retired session releases all resources

- **WHEN** a user creates, opens, and terminates sessions repeatedly over prolonged use
- **THEN** each terminated session's terminal panel is unmounted and its connection, buffer, and listeners are released without retaining dead panel entries

#### Scenario: Visiting more sessions than the retention cap

- **WHEN** the user opens more live sessions than the panel retention limit allows
- **THEN** the least-recently-used background terminal panel is evicted and disconnected while the underlying tmux session remains alive on the server
- **AND** selecting the evicted session again establishes a fresh terminal attachment

#### Scenario: Host removal or connection revision change cleans up panels

- **WHEN** a host is removed or its connection revision changes
- **THEN** all retained terminal panels and associated state for that host are torn down and no longer consume connections or memory

#### Scenario: Switching hosts prunes dead panels from inactive hosts

- **WHEN** a session on an inactive host terminates externally or its connection closes permanently
- **THEN** its panel does not remain indefinitely retained as a live connection after the session ends

### Requirement: Background terminal render throttling

While a retained terminal panel is not the currently viewed terminal, the client SHALL continue reporting its output activity indicator but SHALL defer or coalesce expensive viewport rendering work until the panel becomes active again, so noisy background sessions do not degrade foreground typing or rendering responsiveness.

#### Scenario: Noisy background session does not stall foreground input

- **WHEN** a background retained session emits continuous high-volume output while the user interacts with the active foreground terminal
- **THEN** the background session's sidebar activity indicator still lights up
- **AND** the foreground terminal remains responsive to typing and scrolling

#### Scenario: Returning to a background session shows current output

- **WHEN** the user switches back to a previously backgrounded retained terminal panel
- **THEN** the terminal displays up-to-date content properly fitted to the viewport

### Requirement: Non-overlapping and visibility-aware session polling

The client SHALL prevent overlapping session-list poll requests when a previous poll is still in flight, SHALL pause or reduce automatic polling while the browser tab or window is hidden, and SHALL refresh promptly when the page becomes visible again.

#### Scenario: Slow host does not pile up poll requests

- **WHEN** a session-list poll takes longer than the configured poll interval
- **THEN** the client does not launch concurrent duplicate poll requests for the same host

#### Scenario: Hidden document suspends background polling

- **WHEN** the browser tab or window is hidden
- **THEN** automatic session-list polling pauses and resumes with an immediate refresh when the page becomes visible again

### Requirement: Terminal OSC 52 clipboard synchronization

When an attached local or remote terminal session emits an OSC 52 clipboard write sequence (`ESC ] 52 ; <selection> ; <base64-data> BEL/ST`) within a bounded payload limit, the client SHALL decode the UTF-8 text and write it to the local system clipboard. Clipboard read queries (`?`) SHALL be ignored and SHALL NOT disclose local clipboard contents to the session.

#### Scenario: Remote tmux or application emits OSC 52 write

- **WHEN** a user copies text inside a remote SSH tmux session or TUI program that emits a valid OSC 52 write sequence
- **THEN** the client decodes the text and places it on the local system clipboard, surfacing a warning if clipboard write fails

#### Scenario: OSC 52 clipboard query is ignored

- **WHEN** session output emits an OSC 52 query (`?`)
- **THEN** the client does not read or transmit the local clipboard to the session

#### Scenario: Oversized OSC 52 payload is ignored

- **WHEN** session output emits an OSC 52 payload exceeding the client's bounded size limit
- **THEN** the client ignores the payload without crashing or blocking terminal rendering

### Requirement: Terminal clipboard image paste

When the user triggers a system paste gesture (`Cmd+V`, `Ctrl+Shift+V`, or menu/context paste) or drops an image file onto an attached terminal and the clipboard/drop payload provides image data without plain text, the client SHALL upload the image to the active session's target host and insert the resulting target-host file path into the terminal input stream. `Ctrl+V` SHALL remain forwarded directly to the terminal as control input (`0x16`).

#### Scenario: Paste local screenshot into remote SSH agent prompt

- **WHEN** the user copies an image to the local clipboard and pastes via system paste (`Cmd+V` or `Ctrl+Shift+V`) into an attached remote SSH terminal
- **THEN** the client uploads the image to the remote host, receives the remote temporary path, and inserts that path into the active terminal session

#### Scenario: Paste text still takes normal text paste path

- **WHEN** the user pastes plain text into an attached terminal
- **THEN** the text is pasted directly without triggering image upload

#### Scenario: Image paste failure surfaces a notice

- **WHEN** uploading a pasted image fails because the host is unreachable, staging fails, or the image exceeds the size limit
- **THEN** the client notifies the user of the failure and inserts no broken path into the terminal
