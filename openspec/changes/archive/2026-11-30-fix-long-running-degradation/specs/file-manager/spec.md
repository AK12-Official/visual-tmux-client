# Spec Delta

## ADDED Requirements

### Requirement: Responsive large-file editing without per-keystroke full serialization

The browser text editor SHALL track unsaved changes incrementally during typing without serializing and comparing the entire document string on every keystroke, while preserving accurate dirty indicators, per-tab undo history across tab switches, and optimistic-concurrency save semantics.

#### Scenario: Typing in a large file stays responsive

- **WHEN** a user types continuously in a large open text file
- **THEN** dirty state updates immediately without per-keystroke full-document serialization
- **AND** saving still writes the exact current editor contents with conflict checking intact

#### Scenario: Undoing back to the saved state clears dirty status

- **WHEN** a user edits a file and then undoes all changes back to the last saved content
- **THEN** the tab accurately reflects that there are no unsaved changes
