## MODIFIED Requirements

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

## ADDED Requirements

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
