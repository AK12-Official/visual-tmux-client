# Spec Delta

## ADDED Requirements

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
