## MODIFIED Requirements

### Requirement: Desktop terminal interaction parity

The desktop workspace SHALL preserve byte-faithful terminal output, control-key input, Chinese IME composition and punctuation input, text and image paste, mouse/trackpad history scrolling, unified `Shift`-drag selection/copy, OSC 52 clipboard sync, measured resize, fullscreen refit and reconnect behavior. Copy without a selection SHALL NOT consume `Ctrl+C`. Native menus SHALL NOT intercept required terminal input, and clipboard failures SHALL be visible.

#### Scenario: Input method and paste

- **WHEN** the user composes Chinese text, types punctuation such as `(`, `)`, `:`, or `"` under macOS Chinese IME, and pastes multiline text into a focused desktop terminal
- **THEN** each punctuation character commits on the first press and committed text reaches the selected session without duplicate composition input or lost characters

#### Scenario: Desktop clipboard image paste fallback

- **WHEN** the user invokes paste in the desktop terminal while the OS clipboard contains an image and no plain text, even if the WebView `ClipboardEvent` omits image items
- **THEN** the desktop workspace reads the native clipboard image, uploads it to the active session's host, and inserts the staged file path into the terminal

#### Scenario: Copy versus interrupt

- **WHEN** the user copies selected terminal text and later sends Ctrl+C with no selection
- **THEN** the first action copies the selection and the second reaches the terminal as an interrupt rather than being swallowed by a native menu

#### Scenario: Resize and fullscreen

- **WHEN** the desktop window is resized or the terminal enters and leaves fullscreen
- **THEN** the terminal reports its measured final grid size and tmux renders to the visible viewport

#### Scenario: Sustained output and reconnection

- **WHEN** a session continuously produces output and its attachment is later interrupted and restored
- **THEN** output remains correctly rendered with bounded buffering and reconnection does not replay previous input
