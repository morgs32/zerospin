# Assign command IDs on first Chain admission

**Date:** 2026-12-03

**Status:** Amended 2026-12-18 for [MOR-645](https://linear.app/morganatwork/issue/MOR-645/drive-background-delivery-from-one-repo-alarm-and-order-recorded). The earlier [MOR-587](https://linear.app/morganatwork/issue/MOR-587/assign-uuidv7-command-ids-on-first-chain-admission-and-acknowledge) release and reset authorization applies only to that cutover.

## Release cutover

MOR-587 starts a new command history in each System and environment selected for this cutover. Switch the in-scope SDK, browser clients, Agent producers and receiving Chains together. Initialize affected command storage from an empty baseline, including the connected browser Node and its pending tab submissions. Discard outstanding originals from the previous history, even if an admission reply was lost. Remove the MOR-587 migration that reconstructs their IDs. A pre-cutover push must never enter the replacement history. This is an explicitly authorized reset for this change under [ADR 027](027-connected-browser-node-storage-upgrades.md).

Verify the exact System, environment and affected storage before resetting them. Exercise staging, first admission, reconnect and retry through the normal entrypoints on the new history, then release the fixed Zerospin package group together in a new alpha. The release number is selected against upstream `main` and npm when packaging. [Public npm prereleases](../../README.md#public-npm-prereleases)

## Command identity on first admission

For every connected command, the receiving AggregateChain or ServiceChain assigns the canonical `commandId` on first admission. Both use `cmd_<authoredName>_<uuidv7>`, for example `cmd_reservations_<uuidv7>`. The prefix identifies the authored Aggregate or Service name. The UUIDv7 suffix exposes approximate time. The ID keeps the Aggregate instance ID and the Chain’s admission position private.

Each Chain maintains one last committed UUIDv7 across all its admission methods and releases. On a fresh admission, `appendAggregateCommand` or `appendServiceCommand` must commit the admitted command, the next `aggregateIndex` or `serviceIndex`, and a UUIDv7 strictly greater than that Chain’s previous value in one transaction. Rollback leaves the prior position and UUIDv7 intact. This single value survives restart and compaction. Within that Chain, a later admission therefore always has a greater UUIDv7. Different Chains generate independently.

1. On the first admission or when the clock exceeds the last encoded timestamp, use the current millisecond and seed the UUID sequence.
2. When the clock stalls or moves backward, keep the last encoded timestamp and increment the sequence.
3. When the sequence fills, advance the encoded timestamp by one millisecond and reseed the sequence. Admissions can continue while the wall clock catches up.

Both Chain families call `nextCommandUuidV7` with the last committed suffix and the current time. It seeds the 12-bit sequence and the 62-bit random tail with Web Crypto. Node tests exercise the clock and rollover cases. Workerd tests exercise both Chain families across compaction, eviction and transaction rollback. [UUIDv7 generator](../../packages/core/src/contracts/nextCommandUuidV7.ts) · [Clock cases](../../packages/core/tests/next-command-uuid-v7.spec.ts) · [Chain recovery tests](../../packages/system-worker/tests/native-system-api/native-system-api.workerd.spec.ts)

### Authored names within a System instance

Aggregates and Services share one authored-name namespace per System instance. First acceptance reserves a name for its family for the lifetime of that instance. If `reservations` was accepted as an Aggregate, the reservation survives retirement of every Aggregate release and any future catalog pruning.

`makeSystem` rejects overlapping literal Aggregate and Service names at typecheck and overlapping registry keys at runtime. Deployment preflight reads the existing name reservations and rejects a name changing families before any writes. `SystemRepo.registerSystemSpecTx` checks the reservations again and commits newly accepted names with the SystemSpec. [makeSystem](../../packages/core/src/system/make/makeSystem/makeSystem.ts) · [Name reservations](../../packages/system-worker/src/SystemRepo/registerSystemSpec/authoredNameReservations.ts) · [Registration transaction](../../packages/system-worker/src/SystemRepo/registerSystemSpec/registerSystemSpecTx.ts)

### Before the admission reply

An Agent can evaluate its granted contract locally before admission, so the contract must be able to run without `command.id`. An Aggregate or Service Agent installation identifies its pending prediction by its own `pushIndex`. Only the originating installation receives that `pushIndex` on the selected command, including on redelivery. In the transaction that applies the selected delta, the Agent removes the prediction at that position. A selected command can therefore retire its prediction even while the delivery outbox is still waiting for an admission reply. A replacement installation can reuse a push position and must never receive its predecessor’s position on a selected command. [Agent selected delta transaction](../../packages/agent-worker/src/runtime/makeAgentNodeRuntime.ts) · [Selected command before admission reply](../../packages/system-worker/tests/agent-node-service/agent-node-service.workerd.spec.ts)

For a browser push, the final command carries the canonical ID as `id`. Only the originating AggregateNode or ServiceNode receives its `pushIndex` on that command. The private command resolution already identifies that Node. If the final command arrives before the admission reply, the originating Node finds the saved push by `pushIndex` and records the assigned `id` in the transaction that retains the final command. A later admission reply refers to the same assignment. Other Nodes receive only `id` for command identity. This rule applies to live delivery and reconnect.

### Ordered Agent push replies

For both Agent families, the complete admission success reply is `{ agentVersion, acknowledgedPushIndex }`. AggregateChain and ServiceChain verify the active installation before acknowledging a fresh push or a covered retry. The next consecutive push advances the installation’s checkpoint in the append transaction. A covered retry returns its current checkpoint without appending, including after compaction. A gap fails admission.

AggregateAgentNodeRepo and ServiceAgentNodeRepo check that the returned version matches the delivery and that the checkpoint covers its position. They can then remove that installation’s submitted delivery row. The pending prediction is retired when the selected command arrives with its private `pushIndex`. Either message may arrive first. [AggregateChain admission](../../packages/system-worker/src/AggregateChain/admitAggregateAgentCommandTx.ts) · [ServiceChain admission](../../packages/system-worker/src/ServiceChain/admitServiceAgentCommandTx.ts)

### Ordered browser push replies

AggregateChain and ServiceChain each keep `lastPushIndex` and `lastCommandId` in the bound Node’s durable checkpoint. For the next consecutive push, the Chain assigns the ID, appends the admitted command and advances both checkpoint fields in one transaction. A retry at `lastPushIndex` returns that saved ID, including after compaction. For a positive `pushIndex` below the checkpoint, the Chain returns a typed “already admitted” reply with no ID. Both retries leave history and the checkpoint unchanged. The existing gap rejection applies to a push beyond the next consecutive position.

The two success cases form a discriminated union. This example shows the fields available in each branch.

```ts
const NodePushAdmissionSchema = Schema.Union([
  Schema.Struct({
    _tag: Schema.Literal('Admitted'),
    id: makeAbbreviationIdSchema('cmd'),
  }),
  Schema.Struct({ _tag: Schema.Literal('AlreadyAdmitted') }),
]);
type INodePushAdmission = typeof NodePushAdmissionSchema.Type;
```

`Admitted` covers a fresh admission and a retry of the latest push. The tag selects whether an ID is available. Admission rejections use the failure path. The command’s execution `outcome` arrives separately.

These decisions replace the Node allocation, retry acknowledgement and final-command matching described below. The per-Node checkpoint recovers the ID of that Node’s latest push even when other producers have advanced the Chain-wide UUIDv7.

### Chain-to-Chain admission replies

The source Chain, `sourceIndex` and `operationIndex` identify one recorded operation. The source sends the oldest unresolved position to each destination Chain. A Service or an addressed Aggregate instance has one Chain across its releases. Distinct destinations proceed independently. Positions compare by `sourceIndex` first, then by `operationIndex`. Gaps are expected when intervening operations go elsewhere.

Each destination keeps one `recordedCommandCheckpoints` row per source Chain. [AggregateChain admission](../../packages/system-worker/src/AggregateChain/admitRecordedAggregateCommand.ts) and [ServiceChain admission](../../packages/system-worker/src/ServiceChain/admitRecordedServiceCommand.ts) recheck that row inside the synchronous transaction.

- A greater position appends the admitted command and saves its `sourceIndex`, `operationIndex` and `destinationIndex` together. Rollback or capacity failure advances neither admission nor the checkpoint.
- At the same position, even at capacity, [readAggregateCommand](../../packages/system-worker/src/AggregateChain/readAggregateCommand.ts) or [readServiceCommand](../../packages/system-worker/src/ServiceChain/readServiceCommand.ts) reads the command from local or published history outside the transaction. The frozen address, release, command name, contract version and encoded payload string must match exactly. A match recovers the original `id` and `destinationIndex`. A conflict is a refusal. Unavailable history leaves the checkpoint intact for retry.
- A lower position returns `recorded-command-position-stale` without an assignment. A later checkpoint cannot prove that an earlier operation reached this Chain.

The source [checks the echoed position](../../packages/system-worker/src/commandOperations/admitRecordedCommand.ts) and calls the addressed release’s `AggregateVersionRepo.awaitEvaluatedCommand({ aggregateIndex })` or `ServiceVersionRepo.awaitEvaluatedCommand({ serviceIndex })`. After checking the canonical `id`, [makeCommandDeliveryQueue](../../packages/system-worker/src/commandOperations/makeCommandDeliveryQueue.ts) saves `destinationOutcome` before sending another command to that destination. Otherwise the next admission could overwrite the assignment needed to recover a lost reply. A terminal refusal consumes the unresolved operation without a continuation. Transport uncertainty and capacity leave it pending.

Either result releases the destination. The source chooses the continuation from `outcome.result._tag` independently. It resumes from `destinationOutcome` and any saved `continuationFailure`, appending the child when present and deleting the pending row in one transaction. Rollback retries only that continuation. A retryable failure pauses the affected destination or continuation for one second in the current activation. The Repo alarm drives retries.

The `ordered-recorded-commands-v1` storage layout requires empty affected storage. Read-only preflight rejects a retained catalog using the former unordered assignments before changing durable state.

### External continuations

The Chain that owns the parent command identifies each emitted external operation by the parent command’s canonical `id` and its `operationIndex`. The pending operation and the admitted child retain this pair through recovery. The authored external request still receives its frozen payload.

1. When recording the parent’s original `outcome`, the Chain saves one pending row per external operation. The pinned AggregateVersionRepo or ServiceVersionRepo retains the first observed `externalOutcome` and stores the mapped submission against the same operation so recovery can resume. The Chain keeps the full dispatch payload until that VersionRepo acknowledges its enqueue index.
2. The Chain’s private `admitExternalContinuationTx` checks the exact pending row. In one transaction it calls `appendAggregateCommand` or `appendServiceCommand`, which assigns the child its own canonical `id` and advances the Chain’s admission position and UUIDv7. The same transaction deletes the pending row. Rollback leaves the work pending and preserves both Chain values.
3. After that commit, another observation of the same operation finds the pending row gone. If `system.execute` is still waiting, it can find the admitted child by the parent’s `id` and `operationIndex` in retained commands or published history after compaction.

Completing operation 3 establishes completion of that operation alone. Each pending row tracks its own completion, so child admission advances only the Chain-wide UUIDv7 and admission position. [AggregateChain admission](../../packages/system-worker/src/AggregateChain/admitExternalContinuation.ts) · [ServiceChain admission](../../packages/system-worker/src/ServiceChain/admitExternalContinuation.ts) · [VersionRepo execution](../../packages/system-worker/src/externalOperations/invocationRunner.ts)

## Original decision of 2026-12-03

1. When AggregateNode or ServiceNode first saves an original command, it allocates a `commandId` with `CuidFactory` and saves the ID, the immutable input and the assigned `pushIndex` in one transaction. Every push of that original carries the saved ID and position.
2. AggregateChain or ServiceChain validates the producer binding and checks its durable checkpoint for that `nodeId`. At the next consecutive `pushIndex`, the Chain validates fresh admission, appends the admitted command and advances the checkpoint in one transaction. A gap is rejected. A covered position skips the append.
3. For a fresh admission or a covered retry, the Chain acknowledges the submitted `commandId` alone. The Node matches that ID to its saved original and records admission progress. The execution `outcome` can arrive separately and carries the same command identity on the final command.

### How the originating Session learns what happened

The Session tracks its own submissions by `sessionIndex`. AggregateNode or ServiceNode saves the originating `sessionId` and `sessionIndex` on the same original as the assigned `commandId`. When it receives an admission rejection or the final command, the Node uses the ID to find the original. It reports the rejection or execution `outcome` to that Session against the original `sessionIndex`.

Live updates and reconnects use the same association. Two Sessions can both submit command 7 because the Node qualifies 7 with the originating `sessionId`. The Session can track its pending command from staging through resolution using that one local index.

### Why this works after compaction

A Node may reconnect after AggregateChain or ServiceChain has compacted its copy of the admitted command. The per-Node checkpoint survives compaction. Ordered admission lets the Chain recognize a retry at any covered position without looking up the command in a VersionChain or Archive.

The checkpoint proves that the position was admitted. Once command IDs are allocated independently, it cannot reconstruct or verify the original ID at a compacted position. The protocol therefore depends on the Node permanently binding each assigned position to one command and reusing that assignment on every retry.

This supersedes the browser Node ID derivation and acknowledgement shape described in [ADR 023](023-flat-command-origins-and-claims-free-continuations.md#derived-session-identities-plan-270-phase-2c).
