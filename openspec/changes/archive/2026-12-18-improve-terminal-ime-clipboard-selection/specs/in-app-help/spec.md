## MODIFIED Requirements

### Requirement: Guide content

The embedded guide SHALL cover tmux fundamentals — sessions, windows, panes, the prefix key, copy mode, and configuration — and SHALL include a section on using the client itself: connecting with the token, creating and renaming sessions, what attaching to, detaching from, and closing a terminal panel mean, and unified `Shift`-drag local text selection across macOS and Linux. The guide SHALL be rendered as formatted rich text (headings, code blocks, tables), not as raw markup.

#### Scenario: tmux fundamentals are covered

- **WHEN** the user opens the guide
- **THEN** it contains sections on sessions, windows, panes, the prefix key, copy mode, and configuration

#### Scenario: Client usage is covered

- **WHEN** the user opens the guide
- **THEN** it contains a section on connecting with the token and on the client's session and terminal actions, documenting `Shift`-drag selection uniformly across platforms

#### Scenario: Markup is rendered

- **WHEN** the guide contains headings, code blocks, or tables
- **THEN** they are rendered with styling rather than shown as literal markup characters
