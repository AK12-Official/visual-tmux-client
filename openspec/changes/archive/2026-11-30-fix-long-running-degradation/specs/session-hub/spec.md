# Spec Delta

## ADDED Requirements

### Requirement: Event-driven resume from output backpressure

When terminal output reading pauses because undelivered output reached the high-water threshold, the hub SHALL resume reading promptly as soon as queued output drains below the low-water threshold rather than waiting for a periodic polling timer, avoiding periodic output stalls under sustained throughput.

#### Scenario: High-throughput stream resumes without polling delay

- **WHEN** a session produces sustained output that crosses the backpressure high-water mark and the client drains the queue below the low-water mark
- **THEN** the hub immediately wakes the output reader to continue streaming without introducing periodic timer-interval stall spikes
