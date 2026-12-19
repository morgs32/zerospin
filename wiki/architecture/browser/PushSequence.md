---
title: Original handoff, admission and coherent publication
updated: 2026-12-18
sources:
  - path: packages/browser/src/outbox/makeSessionCommandHandoff.ts
    sha: 5520c95bd7026c82d784e8f3504d116a3ebb5269
    lines: 232-279
  - path: packages/core/src/AggregateNode/acceptAggregateOriginalTx.ts
    sha: c214fc5784c5525a03c6e0c7b2d7b2e740f9c9b3
    lines: 56-117
  - path: packages/core/src/ServiceNode/acceptServiceOriginalTx.ts
    sha: cb6bf3282c20573a88c93726de0c1436bda81f5f
    lines: 53-105
  - path: packages/core/src/AggregateNode/AggregateNode.ts
    sha: e53cad69283df682987ea9c0d462383fe93f2930
    lines: 195-1486
  - path: packages/core/src/ServiceNode/ServiceNode.ts
    sha: 39f194ab259ddab8e3af6ec4e77676916f833aeb
    lines: 143-787
  - path: packages/browser/src/sessionReplica/makeAggregateReplicaReceiver.ts
    sha: 06dcef754e908e5c745b0c61483875f3f15d7126
    lines: 87-244
  - path: packages/browser/src/sessionReplica/makeServiceReplicaReceiver.ts
    sha: cd228cb6626c01ee3b3dd73bba59855db810faac
    lines: 105-140
  - path: packages/core/src/Node/makeNodeSubscriptions.ts
    sha: fce7d8847e601f195b888deaed05ef44ddf98f8d
    lines: 39-163
  - path: packages/core/src/AggregateNode/aggregateNodeTables.ts
    sha: 77898d9bbf597aae73b99d1613bcb536f968c7c4
    lines: 17-57
  - path: packages/core/src/ServiceNode/serviceNodeTables.ts
    sha: e31ca783af2343a89a82672d4de04c9de6d5d168
    lines: 15-50
  - path: packages/core/src/AggregateNode/readAggregateNodeOutcomeIndex.ts
    sha: 6aea8ebef5fe75cb436ea75ec2282e9d92feb012
    lines: 8-27
  - path: packages/core/src/ServiceNode/readServiceNodeOutcomeIndex.ts
    sha: 181c8678509b2aa36f0b428c5dd667ccacc6e176
    lines: 8-27
  - path: packages/core/src/sessionExecution/replayOptimisticCommandTx.ts
    sha: 28318d528a1a6e8fd645c7cc13d148927f9c251f
    lines: 31-77
  - path: packages/core/src/aggregateSession/installAggregateNodeView.ts
    sha: a372e022645811cbeb9a17c29555ea0b97a52dd8
    lines: 66-247
  - path: packages/core/src/serviceSession/installServiceNodeView.ts
    sha: f794eb6511567508aaba8ae3fba66139a76c16d6
    lines: 64-240
  - path: packages/core/src/aggregateSession/replayLocalAggregateCommandsTx.ts
    sha: 77ea5aeb804b63a8b012754c60cc1188d2058774
    lines: 39-84
  - path: packages/core/src/serviceSession/replayLocalServiceCommandsTx.ts
    sha: d7579340e0868dc2d1755644ca6dd600e3486373
    lines: 36-81
  - path: packages/core/src/aggregateSession/aggregateSessionRepoDbConfig.ts
    sha: 63ad0bf1e0545e05b9cca066a918352e1d6631da
    lines: 9-57
  - path: packages/core/src/serviceSession/serviceSessionRepoTables.ts
    sha: 9076b3c182fe7ab2ab1e08c7075b48695da381d2
    lines: 9-57
---

# Original handoff, admission and coherent publication

Local staging, Node retention, AggregateChain/ServiceChain admission, execution commit and final exposure are distinct facts. A retention reply stops handoff. Installing a covering Node view transfers optimistic ownership to the captured graph.

## Trigger

1. `makeSessionCommandHandoff` observes committed local originals and submits full recovery input through the current attachment.
   - [`makeSessionCommandHandoff.ts:232-279`](../../../packages/browser/src/outbox/makeSessionCommandHandoff.ts#L232-L279) — observes pending commands and schedules the handoff pump.

```mermaid
sequenceDiagram
    participant makeSessionCommandHandoff
    participant AggregateNode
    participant makeAggregateReplicaReceiver
    participant makeNodeSubscriptions
    makeSessionCommandHandoff->>AggregateNode: node.accept(...)
    AggregateNode-->>makeSessionCommandHandoff: sessionId, sessionIndex, nodeId, nodeIndex, pushIndex
    makeSessionCommandHandoff->>makeAggregateReplicaReceiver: receiver.retainCoordinates(...)
    makeNodeSubscriptions->>AggregateNode: lease.capture()
    AggregateNode-->>makeNodeSubscriptions: resources, checkpoint, Node prefix, owned coverage
    makeNodeSubscriptions->>makeAggregateReplicaReceiver: lease.sink.view(...)
```

## Annotated workflow steps

1. Compare an exact original retry before current readiness and allocation checks; otherwise retain one new original and publish.
   - [`acceptAggregateOriginalTx.ts:56-117`](../../../packages/core/src/AggregateNode/acceptAggregateOriginalTx.ts#L56-L117) — compares reconstructed immutable input before checking availability, identity, release membership and new positions.
   - [`acceptServiceOriginalTx.ts:53-105`](../../../packages/core/src/ServiceNode/acceptServiceOriginalTx.ts#L53-L105) — performs the Service retry and exact-bound-contract checks.
2. Return Session-correlated Node allocation coordinates and wake publication even on an exact retry.
   - [`AggregateNode.ts:772-801`](../../../packages/core/src/AggregateNode/AggregateNode.ts#L772-L801) — publishes after the gated retention transaction and returns its minimal coordinates.
   - [`ServiceNode.ts:476-495`](../../../packages/core/src/ServiceNode/ServiceNode.ts#L476-L495) — retains and publishes through the corresponding Service gate.
3. Enrich the existing local row without removing its overlay.
   - [`makeAggregateReplicaReceiver.ts:87-110`](../../../packages/browser/src/sessionReplica/makeAggregateReplicaReceiver.ts#L87-L110) — records nullable original coordinates without replacing resources or inverses.
   - [`makeServiceReplicaReceiver.ts:105-140`](../../../packages/browser/src/sessionReplica/makeServiceReplicaReceiver.ts#L105-L140) — records Service original retention against the current attachment.
4. Sample the attachment's current interests inside the Node SQL gate.
   - [`AggregateNode.ts:757-770`](../../../packages/core/src/AggregateNode/AggregateNode.ts#L757-L770) — registers a capture closure that reads current requests inside the Node transaction.
   - [`ServiceNode.ts:460-473`](../../../packages/core/src/ServiceNode/ServiceNode.ts#L460-L473) — binds Service capture to the same gated boundary.
5. Return one coherent optimistic graph and its exact coverage.
   - [`AggregateNode.ts:497-543`](../../../packages/core/src/AggregateNode/AggregateNode.ts#L497-L543) — captures metadata, Node maxima, private progress, resources and command coverage together.
   - [`ServiceNode.ts:273-305`](../../../packages/core/src/ServiceNode/ServiceNode.ts#L273-L305) — captures the Service graph with `serviceIndex` and its Node prefix.
6. Deliver outside SQLite, then acknowledge the installed view.
   - [`makeNodeSubscriptions.ts:39-65`](../../../packages/core/src/Node/makeNodeSubscriptions.ts#L39-L65) — completes capture before invoking `sink.view`, with retirement and publication-epoch fences.
   - [`makeAggregateReplicaReceiver.ts:209-244`](../../../packages/browser/src/sessionReplica/makeAggregateReplicaReceiver.ts#L209-L244) — runs installation before publishing the current initialized capability.

## Immutable Node history and derived resources

AggregateNode and ServiceNode retain authoritative model rows, immutable original/final command rows and singleton metadata. The Node allocates a private `pushIndex` for each original. Connected originals initially have a null `id`. A fresh acknowledgement or an entitled selected final binds the Chain-assigned ID to that original. The final occupies its own `nodeIndex`. Retried input cannot replace history. AggregateNode retains each original's full claims because standalone originals may have different valid claims; ServiceNode reconstructs claims from its one immutable complete-claims binding.

- [`aggregateNodeTables.ts:17-57`](../../../packages/core/src/AggregateNode/aggregateNodeTables.ts#L17-L57) — separates original/final indexes and retains Aggregate claims, staging input, failure and selected final delta.
- [`serviceNodeTables.ts:15-50`](../../../packages/core/src/ServiceNode/serviceNodeTables.ts#L15-L50) — retains Service history and `serviceIndex` without repeating its immutable bound claims.

`admittedThroughPushIndex` records AggregateChain/ServiceChain admission progress. `outcomeIndex` is the contiguous original producer prefix with same-ID retained finals and stops at the first gap. Neither is the public `aggregateIndex`/`serviceIndex` checkpoint; `afterNodeIndex` belongs to the replica's installed Node prefix.

- [`readAggregateNodeOutcomeIndex.ts:8-27`](../../../packages/core/src/AggregateNode/readAggregateNodeOutcomeIndex.ts#L8-L27) — scans original push positions and stops on the first missing or unresolved position.
- [`readServiceNodeOutcomeIndex.ts:8-27`](../../../packages/core/src/ServiceNode/readServiceNodeOutcomeIndex.ts#L8-L27) — computes the corresponding contiguous Service completion prefix.

The memory-only optimistic graph combines the authoritative baseline with unresolved Node originals in `nodeIndex` order. Its cache key includes Node generation, captured prefix and authoritative checkpoint. Replay uses original staging time and preserves operation order; an expected refusal contributes no speculative changes while its original remains pending. A defect withholds the derived view without undoing a previously committed authoritative final. Restart reconstructs from durable input.

- [`AggregateNode.ts:676-754`](../../../packages/core/src/AggregateNode/AggregateNode.ts#L676-L754) — reads unresolved originals, caches projected resources and records projection failure separately.
- [`ServiceNode.ts:412-456`](../../../packages/core/src/ServiceNode/ServiceNode.ts#L412-L456) — constructs the Service projection from retained originals and `serviceIndex`/hash.
- [`replayOptimisticCommandTx.ts:31-79`](../../../packages/core/src/sessionExecution/replayOptimisticCommandTx.ts#L31-L77) — validates result/operations inside a savepoint and recognizes only specific expected refusals after rollback.

## Installing a captured Node view

Both installers own one synchronous transaction. Aggregate installation additionally binds the local `sessionId`; Service identity comes from its frozen definition and admitted capability. Both validate checkpoint completeness, safe Node coordinates, monotonic public/Node positions, exact owned-command coverage and same-ID final resolutions before replacing any resources.

1. Validate the bound identity, existing singleton metadata, generation, coverage and final position/failure consistency.
2. Validate every complete model envelope, replace resource rows and clear obsolete local inverses.
3. Enrich existing own command rows with Node coordinates and compact final resolutions, preserving original payload and `stagingOutcome: { result, completedAt }`; replace the captured metadata.
4. Replay unresolved own originals with no Node position or a position beyond `afterNodeIndex`, in `sessionIndex` order, rebuilding only their current inverses. Covered input is already in the captured graph and is not replayed locally.

- [`installAggregateNodeView.ts:66-195`](../../../packages/core/src/aggregateSession/installAggregateNodeView.ts#L66-L195) — validates Aggregate identity, singleton session ID, monotonic checkpoints, exact coverage and compact resolutions before replacement.
- [`installAggregateNodeView.ts:196-247`](../../../packages/core/src/aggregateSession/installAggregateNodeView.ts#L196-L247) — validates resources, replaces graph/inverses, enriches existing rows, writes metadata and replays uncovered input atomically.
- [`installServiceNodeView.ts:64-190`](../../../packages/core/src/serviceSession/installServiceNodeView.ts#L64-L190) — validates the Service definition, `serviceIndex`/hash, Node coverage and compact resolutions.
- [`installServiceNodeView.ts:191-240`](../../../packages/core/src/serviceSession/installServiceNodeView.ts#L191-L240) — replaces the Service graph, updates existing own rows and metadata, then runs local replay.
- [`replayLocalAggregateCommandsTx.ts:39-84`](../../../packages/core/src/aggregateSession/replayLocalAggregateCommandsTx.ts#L39-L84) — selects uncovered unresolved Aggregate originals in local order and preserves `completedAt`.
- [`replayLocalServiceCommandsTx.ts:36-81`](../../../packages/core/src/serviceSession/replayLocalServiceCommandsTx.ts#L36-L81) — applies the same coverage predicate with Service claims and contracts.

When a capture includes A and a concurrent local B arrives after that capture, replacement installs A's graph and replays B once. The [sessions handbook](../../../docs/content/handbook/sessions-and-synchronization.md) explains this reader-visible behavior. Installer failure rolls back replacement. `inverseOperations: null` means no currently applied local overlay; an empty array records a successful no-op replay.

A compact same-ID final position resolves the local command even with an empty selected delta and null private failure. Failure nullability does not establish canonical Success. The full `outcome: { result: Success | Failure, finalizedAt }` remains in the owning Chain history. Origin-specific failure notification follows the local commit.

- [`aggregateSessionRepoDbConfig.ts:9-57`](../../../packages/core/src/aggregateSession/aggregateSessionRepoDbConfig.ts#L9-L57) — retains one row per own canonical command and Aggregate replica metadata.
- [`serviceSessionRepoTables.ts:9-57`](../../../packages/core/src/serviceSession/serviceSessionRepoTables.ts#L9-L57) — retains Service own commands and the three-field installed checkpoint.

## Retry, replacement and close

A lost retention reply recovers by comparing the full original plus any known Node coordinates. A conflicting original or missing known original fails before replacement; coalescing retains unresolved attachment interests. No shared pending commands or final deltas are imported into a replica's own command table.

- [`AggregateNode.ts:565-660`](../../../packages/core/src/AggregateNode/AggregateNode.ts#L565-L660) — checks complete recovery input and known coordinates before returning owned coverage and optional same-ID resolution.
- [`ServiceNode.ts:330-402`](../../../packages/core/src/ServiceNode/ServiceNode.ts#L330-L402) — validates Service ownership, original equality and matching final evidence.

Explicit connection retry only clears eligible closed/timed-out transport state after the old attempt stops and drains. It preserves Node identity, retained history, resources and checkpoint. Persistence, projection, authentication, sign-out, admission and checkpoint failures remain blocked.

- [`AggregateNode.ts:1456-1486`](../../../packages/core/src/AggregateNode/AggregateNode.ts#L1456-L1486) — permits only classified transport failures with usable local state.
- [`ServiceNode.ts:757-787`](../../../packages/core/src/ServiceNode/ServiceNode.ts#L757-L787) — rechecks the corresponding Service transport retry conditions.

Existing authorized replacement pauses publication and obtains each live attachment's acknowledgement outside SQL before replacing durable state and rotating Node identity. Unsupported or unresponsive attachments prevent deletion. Close prevents new SQL, retires remote waits, drains local publication and admitted SQL, and closes derived resources before the storage owner releases its namespace.

- [`makeNodeSubscriptions.ts:100-163`](../../../packages/core/src/Node/makeNodeSubscriptions.ts#L100-L163) — fences publication during reset and requires each active attachment's bounded reset acknowledgement.
- [`AggregateNode.ts:195-211`](../../../packages/core/src/AggregateNode/AggregateNode.ts#L195-L211) — fences and drains Aggregate work before closing optimism.
- [`ServiceNode.ts:143-160`](../../../packages/core/src/ServiceNode/ServiceNode.ts#L143-L160) — preserves the Service close ordering.

[SessionWebSocket](./SessionWebSocket.md) owns authoritative incoming replay for Actor connections. [SelectedViews](../server/SelectedViews.md) owns selected publication; [AgentExecution](../server/AgentExecution.md) owns automatic Agent commands. This documentation migration does not establish the runtime acceptance recorded separately by Plans 234 and 236.

## Submission identity and admission recovery

Handoff and snapshot coverage use `(sessionId, sessionIndex)`. Each Session row records `nodeId`, `nodeIndex` and `pushIndex` together after retention. These coordinates stop handoff retries. Local inverses and optimism remain until a covering view installs. Connected Nodes send ID-less originals to `AggregateChain.admitFromAggregateNode` or `ServiceChain.admitFromServiceNode`. On the first admission, `appendAggregateCommand` or `appendServiceCommand` assigns an ordered UUIDv7 command ID and appends at the next Chain position in the same transaction. Standalone AggregateNode derives its local execution ID from its own `nodeId` and `pushIndex`.

- [`acceptAggregateOriginalTx.ts`](../../../packages/core/src/AggregateNode/acceptAggregateOriginalTx.ts) — compares immutable submission input before allocation and returns the original assignment on retry.
- [`installAggregateNodeView.ts`](../../../packages/core/src/aggregateSession/installAggregateNodeView.ts) — validates coverage, preserves Session allocation progress, and replays uncovered overlays atomically.

A [protected Aggregate Actor](../server/admitAggregateCommands.md#annotated-workflow-steps) must pass the current grant check on every push, including retries of covered positions.

AggregateNode and ServiceNode advance admission progress on a matching private push position. A fresh admission or retry at the latest admitted position returns `{ _tag: 'Admitted', id }`. An older covered position returns `{ _tag: 'AlreadyAdmitted' }` and can advance progress while the ID is unknown. The originating Node can also bind the ID from a selected final carrying its private push position. The final and admission acknowledgement can arrive in either order. When the final command arrives first, the Node retains it immediately and waits for the outstanding admission reply before sending its next push on that socket. A gap reply reports the expected position and leaves admission progress unchanged. Execution and its `outcome` arrive separately.

- [`AggregateNode.ts`](../../../packages/core/src/AggregateNode/AggregateNode.ts) — rejects impossible progress and preserves original/final tracking.
