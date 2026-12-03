# Acknowledge ordered Node pushes by commandId

**Date:** 2026-12-03

**Status:** Accepted. Implementation pending.

## Decision

1. When AggregateNode or ServiceNode first saves an original command, it allocates a `commandId` with `CuidFactory` and saves the ID, the immutable input and the assigned `pushIndex` in one transaction. Every push of that original carries the saved ID and position.
2. AggregateChain or ServiceChain validates the producer binding and checks its durable checkpoint for that `nodeId`. At the next consecutive `pushIndex`, the Chain validates fresh admission, appends the admitted command and advances the checkpoint in one transaction. A gap is rejected. A covered position skips the append.
3. For a fresh admission or a covered retry, the Chain acknowledges the submitted `commandId` alone. The Node matches that ID to its saved original and records admission progress. The execution `outcome` can arrive separately and carries the same command identity on the final command.

## Why this works after compaction

A Node may reconnect after AggregateChain or ServiceChain has compacted its copy of the admitted command. The per-Node checkpoint survives compaction. Ordered admission lets the Chain recognize a retry at any covered position without looking up the command in a VersionChain or Archive.

The checkpoint proves that the position was admitted. Once command IDs are allocated independently, it cannot reconstruct or verify the original ID at a compacted position. The protocol therefore depends on the Node permanently binding each assigned position to one command and reusing that assignment on every retry.

This supersedes the browser Node ID derivation and acknowledgement shape described in [ADR 023](023-flat-command-origins-and-claims-free-continuations.md#derived-session-identities-plan-270-phase-2c).
