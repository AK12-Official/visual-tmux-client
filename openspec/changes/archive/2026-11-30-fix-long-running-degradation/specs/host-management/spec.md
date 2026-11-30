# Spec Delta

## ADDED Requirements

### Requirement: Non-blocking remote terminal teardown under stalled I/O

Closing or detaching a remote SSH terminal attachment SHALL complete promptly without deadlocking even when an input write or window-resize request is blocked on a stalled or half-open remote transport. Closing the underlying transport SHALL unblock any in-flight terminal I/O and release all associated goroutines and connection-pool capacity.

#### Scenario: Client disconnects while remote write is stalled

- **WHEN** a remote terminal input write or resize is blocked on an unresponsive SSH transport and the browser disconnects or the hub shuts down
- **THEN** terminal teardown closes the underlying SSH transport promptly without deadlocking
- **AND** the blocked write unblocks and returns an error while the connection-pool slot is released

### Requirement: Keepalive monitoring for dedicated SSH terminal connections

Dedicated SSH connections opened for remote terminals SHALL send periodic keepalive probes using the configured host keepalive interval and close the transport when the peer stops responding, preventing half-open terminal connections from permanently holding goroutines and host concurrency slots.

#### Scenario: Half-open remote terminal connection times out

- **WHEN** a dedicated remote terminal SSH connection stops answering keepalive probes after a network drop or sleep
- **THEN** the hub closes the dead transport, notifies the attached client of the transport failure, and returns the concurrency slot to the host pool

### Requirement: Race-free connection pool invalidation during dial

Invalidating a host or shutting down the connection manager while a control or dedicated SSH connection is still dialing SHALL NOT leave orphaned SSH clients, running keepalive loops, resurrected host pools, or permanently leaked concurrency slots once the in-flight dial finishes.

#### Scenario: Host invalidated mid-dial

- **WHEN** a host is edited or removed while a new control or dedicated SSH dial is in progress
- **THEN** the completed dial detects the revocation, closes the newly established SSH client immediately, starts no keepalive loop, and releases its concurrency slot
