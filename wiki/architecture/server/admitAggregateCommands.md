---
title: Aggregate Command Admission
updated: 2026-12-18
sources:
  - path: packages/system-worker/src/aggregateSessionChain/disposeConnection.ts
    sha: c3c3acd316d0ac02bf885e567ba4009d879b0691
    lines: 1-37
  - path: packages/system-worker/src/aggregateSessionChain/readAggregateConnectionCapabilities.ts
    sha: 4e43a34da65882bdb8b735422f6d72c9cfd1a0b0
    lines: 1-71
  - path: packages/system-worker/src/aggregateProjection/decodeAgentOutboxPublication.ts
    sha: 6f8d40b1bbeae9dfc6b4877b7fbd02ad0344c607
    lines: 1-20
  - path: packages/system-worker/src/aggregateProjection/aggregateProjectionDbConfig.ts
    sha: 25cd8287f17ba69ff9e86d9369a3fe93605149f7
    lines: 1-43
  - path: packages/system-worker/src/AggregateChain/AggregateChain.ts
    sha: ba48eaa0d4db2ed5300e44d92209cacc0d782b8c
    lines: 1-1142
  - path: packages/system-worker/src/AggregateChain/admitFromAggregateNode/admitFromAggregateNode.ts
    sha: e1a31ab394a7c9ff11110a0317d81685453a13bd
    lines: 1-93
  - path: packages/system-worker/src/AggregateChain/admitFromAggregateNode/admitFromAggregateNodeTx.ts
    sha: e39150a4a994a732187b5358f85c7929da145c0e
    lines: 1-86
  - path: packages/owner-release-worker/src/AggregateVersionRepo/finalizeCommand/finalizeCommand.ts
    sha: fd23e3608c5f86dd698dae9939fba093dfa10a5c
    lines: 1-125
  - path: packages/system-worker/src/AggregateVersionRepo/materializeCommandTx.ts
    sha: 64c0eeb9f7e69cb9072462db939f1bd6ebb62812
    lines: 1-97
  - path: packages/owner-release-worker/src/AggregateVersionRepo/AggregateVersionRepo.ts
    sha: 6e022fca970cadd0e01aef5113b0c3ba159c6cdb
    lines: 1-570
  - path: packages/system-worker/src/aggregateProjection/evaluatedCommandsFanoutSubscriber/evaluatedCommandsFanoutSubscriber.ts
    sha: 6cceb41888d34b380d1dd93bbe551844b12494e7
    lines: 1-102
  - path: packages/system-worker/src/aggregateProjection/applyEvaluatedCommands/applyEvaluatedCommandsTx.ts
    sha: e316a1bccd39466b96026ed0605cb2ba214f45a4
    lines: 37-147
  - path: packages/system-worker/src/aggregateSessionChain/AggregateSessionChain.ts
    sha: f5b7afe988761d426dcec6640f1db7c2e200a914
    lines: 1-276
  - path: packages/system-worker/src/aggregateSessionChain/onMessage/admitAggregateSessionCommand.ts
    sha: 44c81b5c8d5f7bbea23ff1cdf6ea3652ac14e187
    lines: 1-80
  - path: packages/system-worker/src/executeDirectAggregateCommand/executeDirectAggregateCommand.ts
    sha: 8b10f42233be6f4457b35d849c7f11703484b8d3
    lines: 1-30
  - path: packages/system-worker/src/makeFanoutQueue/makeFanoutQueue.ts
    sha: bbd44d38eccfd339a014f46b01c729e58e6a425f
    lines: 1-549
  - path: packages/system-worker/src/makeFanoutQueue/makeFanoutQueueStorage.ts
    sha: 467ae1754a34f54d49029d63465e1c82b2a880e2
    lines: 1-211
  - path: packages/system-worker/src/makeFanoutQueue/runFanoutDeliveries.ts
    sha: a4f29c6140a1508cca3f5b393f7931347a796307
    lines: 1-72
  - path: packages/system-worker/src/AggregateChain/readAdmittedAggregateCommand.ts
    sha: 457726d3b42c80a29d4657b916338853a406d2b9
    lines: 1-28
  - path: packages/system-worker/src/AggregateChain/admitFromAggregateNode/validateAggregateSubmission.ts
    sha: 79d4ca53dda085441bbcda03b1369f1990f6553d
    lines: 1-39
  - path: packages/system-worker/src/AggregateVersionChain/AggregateVersionChain.ts
    sha: cedf1d8b3ddf46e252ae4cf1430ce476c0a23b8e
    lines: 1-659
  - path: packages/system-worker/src/AggregateActorVersionRepo/AggregateActorVersionRepo.ts
    sha: 22359e4f81d4fbf6485c0f0587f9854f8d657c6c
    lines: 1-199
  - path: packages/system-worker/src/aggregateProjection/getSnapshot/getSnapshot.ts
    sha: 7f34606c2beaf270ffe2f92dd8e5fc690b63aef2
    lines: 41-250
  - path: packages/system-worker/src/AggregateActorVersionRepo/aggregateActorVersionRepoMigratableDORepoConfig.ts
    sha: 2965ad8e0e49b0751ec2daaecaa660d4c025d5d6
    lines: 1-33
  - path: packages/system-worker/src/AggregateChain/recordOriginalCommandOutcomeTx.ts
    sha: fbe2c24aa298b7064eab6896535685213547200d
    lines: 45-144
  - path: packages/owner-release-worker/src/AggregateVersionRepo/finalizeCommand/finalizeCommandRows.ts
    sha: 420cfc5d012ff3c66e5e2b67fd32c66c7928348d
    lines: 1-51
  - path: packages/owner-release-worker/src/AggregateVersionRepo/validateCommandIdentity.ts
    sha: 483b540637c37a7808dcd23b5fd5112a548bb1fa
    lines: 1-76
  - path: packages/system-worker/src/makeOutboxQueue/makeOutboxQueue.ts
    sha: d9813277f3d30ed60df15856866f001b2a1da5be
    lines: 1-305
  - path: packages/system-worker/src/AggregateChain/readReplayPage.ts
    sha: 54b19d698388d8994d3b89f730e0cb028698beab
    lines: 1-91
  - path: packages/system-worker/src/AggregateChain/enrollAggregateReleases/enrollAggregateReleases.ts
    sha: 4ae24cda98069ff0aef40c9ef166af1a1fb5e947
    lines: 1-62
  - path: packages/system-worker/src/AggregateChain/admitExternalContinuation.ts
    sha: f9c1b50db2eb5fc8da9625b38e983f6f9d508c7c
    lines: 1-216
  - path: packages/system-worker/src/AggregateVersionChain/evaluatedAggregateCommand.ts
    sha: 89662fbdfe4f2b4fc84d9a15cdf4baf5881cc43c
    lines: 1-190
  - path: packages/owner-release-worker/src/AggregateVersionRepo/readEvaluatedCommand/readEvaluatedCommand.ts
    sha: b0b0d11c07e37480058695769107ba769397ad08
    lines: 1-15
  - path: packages/core/src/contracts/CommandOutcomeSchema.ts
    sha: e6c7d66d7a6e54748326887c7c515a9aa70edd7c
    lines: 1-18
  - path: packages/system-worker/src/aggregateSessionChain/aggregateSessionChainDbConfig.ts
    sha: 281b9f990245aaba1b49f8bdeeac0cfa501bcff6
    lines: 1-67
  - path: packages/core/src/aggregateSession/aggregateExposedCommandsTable.ts
    sha: 40fab7078aa97e727f477415242f760f999f459e
    lines: 1-37
  - path: packages/system-worker/src/ownerOperations/validateReleaseAdmission.ts
    sha: 3e1928e285efe963d146f3a6a8591b6a23fead13
    lines: 1-72
  - path: packages/system-worker/src/AggregateChain/appendAggregateCommand.ts
    sha: f25cac6428eae9842797416ae455036530141a65
    lines: 1-66
  - path: packages/system-worker/src/externalOperations/resolveWorkContract.ts
    sha: 5746d5b653948378f462a85501e7f2c3619059cb
    lines: 1-30
  - path: packages/system-worker/src/AggregateChain/admitDirectSystemAggregateCommandTx.ts
    sha: 8cbd1bb7c59fee54cdce74bf367920220f3500ef
    lines: 1-54
  - path: packages/system-worker/src/executeSystemAggregateCommand/executeSystemAggregateCommand.ts
    sha: 63662b30755bf27cddbbc64d77c4e4a357816fb1
    lines: 1-30
  - path: packages/system-worker/src/AggregateChain/aggregateChainDbConfig.ts
    sha: 7cbad918dc1321d616d91dda96bc250dcdd39505
    lines: 14-22
  - path: packages/system-worker/src/AggregateChain/compactAggregateHistory.ts
    sha: 9d203ded826484272ba110e074fc096b760866e6
    lines: 24-54
  - path: packages/system-worker/src/AggregateChain/executeDirectSystemCommand/executeDirectSystemCommand.ts
    sha: 5c804efd287d00cc26b2f5f5a070ed83fc4c5f96
    lines: 1-80
  - path: packages/system-worker/src/externalOperations/invocationRunner.ts
    sha: 417409dc994c138e56ee6fe2bcc70a2e871995f3
    lines: 1-377
  - path: packages/system-worker/src/AggregateChain/getSessionGrant/getSessionGrant.ts
    sha: d8142f11946ff7e2f891721ba78616890e18b1c7
    lines: 1-56
---

AggregateChain owns admitted input, nullable original outcome and complete pending
external requests. It stores no original evaluated-command history or dispositionChainHash. AggregateVersionRepo evaluates commands and commits resources
plus a single complete VersionChain publication. AggregateVersionArchive retains all
model and external operations. Actor projection Repos apply model operations only.

## Trigger

1. Ordinary session or administrative input reaches the bound AggregateChain.
   - [`AggregateChain.admitFromAggregateNode`](../../../packages/system-worker/src/AggregateChain/AggregateChain.ts) — passes the admission page and the grant ID to the Chain’s admission procedure.
2. Direct execution uses that same admission order and requested command result.
   - [`AggregateChain.executeDirectSystemCommand`](../../../packages/system-worker/src/AggregateChain/executeDirectSystemCommand/executeDirectSystemCommand.ts#L30-L46) — waits for the addressed release to evaluate the admitted command at its Aggregate index.

```mermaid
sequenceDiagram
  autonumber
  participant Caller
  participant AggregateChain
  participant AggregateVersionRepo
  participant AggregateVersionChain
  participant AggregateActorVersionRepo
  participant AggregateActorVersionChain
  Caller->>AggregateChain: chain.admitFromAggregateNode(...)
  opt Protected Aggregate Actor, including a retry
    AggregateChain->>AggregateVersionRepo: repo.checkSessionAccess(...)
  end
  AggregateChain->>AggregateChain: admitFromAggregateNodeTx(...)
  AggregateChain-->>Caller: ordered Admitted or AlreadyAdmitted replies
  AggregateChain->>AggregateVersionRepo: finalizeCommandSubscriber.receive(...)
  AggregateVersionRepo->>AggregateVersionRepo: materializeCommandTx(...)
  AggregateVersionRepo-->>AggregateChain: complete IEvaluatedAggregateCommand
  AggregateChain->>AggregateChain: recordOriginalCommandOutcomeTx(...)
  AggregateVersionRepo->>AggregateVersionChain: chain.appendEvaluatedCommands(...)
  AggregateVersionChain->>AggregateActorVersionRepo: subscriber.receive(...)
  AggregateActorVersionRepo->>AggregateActorVersionChain: chain.appendExposedCommands(...)
```

## Annotated workflow steps

1. Decode ordinary input at the admission boundary.
   - [`admitFromAggregateNode`](../../../packages/system-worker/src/AggregateChain/admitFromAggregateNode/admitFromAggregateNode.ts) — bounds the page and looks up the Node producer for each command.
2. Verify the producer's `grantId` and call `getSessionGrant` before `isNextNodePushIndex`. A covered push must still pass the [current access check](./SelectedViews.md#protected-aggregate-access). Denial or unavailability prevents even a retry acknowledgement.
   - [`admitFromAggregateNode`](../../../packages/system-worker/src/AggregateChain/admitFromAggregateNode/admitFromAggregateNode.ts) — checks the grant before separating covered positions from fresh release validation.
   - [`getSessionGrant`](../../../packages/system-worker/src/AggregateChain/getSessionGrant/getSessionGrant.ts) — asks the addressed AggregateVersionRepo about the verified user and checks the answer against the captured grant.
3. Validate the addressed release, claims and payload for fresh positions. In the synchronous transaction recheck the producer, current grant and push position. For each fresh position, `appendAggregateCommand` assigns the canonical ID. Commit the admitted command, `commandProgress.admittedThroughIndex`, `commandProgress.lastUuidV7` and the producer’s `(lastPushIndex, lastCommandId)` together.
   - [`admitFromAggregateNodeTx.ts:50-86`](../../../packages/system-worker/src/AggregateChain/admitFromAggregateNode/admitFromAggregateNodeTx.ts#L50-L86) — checks the producer binding and current grant before returning a covered position or appending a command.
   - [`validateReleaseAdmission.ts:43-78`](../../../packages/system-worker/src/ownerOperations/validateReleaseAdmission.ts#L43-L78) — resolves the exact Actor/Agent/System grant, requires the registered contract version, validates Actor claims and Aggregate identity, and validates submitted payload.
   - [`admitAggregateSessionCommand.ts:36-61`](../../../packages/system-worker/src/aggregateSessionChain/onMessage/admitAggregateSessionCommand.ts#L36-L61) — binds the flat admitted Actor fields, owner/Node/session identity and exact permitted contract version at ingress.
4. Return one reply per submitted position after the batch commits. The next position and a retry of the latest position return `{ _tag: 'Admitted', id }`. An older covered position returns `{ _tag: 'AlreadyAdmitted' }`. Execution proceeds independently.
   - [`appendAggregateCommand`](../../../packages/system-worker/src/AggregateChain/appendAggregateCommand.ts) — assigns the canonical `id`, inserts the admitted command with null outcome and advances `admittedThroughIndex` and `lastUuidV7` in the same transaction.
5. Send the oldest admitted command with null outcome to its retained release.
   - [`AggregateChain`](../../../packages/system-worker/src/AggregateChain/AggregateChain.ts) — passes `repoAlarms.commitWithRecovery` into admission and routes each pending original to the `finalizeCommandSubscriber` for its retained `aggregateVersion`.
6. [Recheck access for a fresh protected original](./executeAggregateCommand.md#protected-originals) before committing resources or refusal, checkpoint and the complete VersionChain publication.
   - [`materializeCommandTx.ts:69-97`](../../../packages/system-worker/src/AggregateVersionRepo/materializeCommandTx.ts#L69-L97) — skips execution on access denial and retains the evaluated command.
7. Return that same complete committed evaluated command through the original RPC.
   - [`finalizeCommandRows.ts:1-28`](../../../packages/owner-release-worker/src/AggregateVersionRepo/finalizeCommand/finalizeCommandRows.ts#L1-L28) — returns full output rather than reducing the reply to outcome-only data.
8. Validate the bound evaluated command and atomically retain `commands.outcome`, advance `commandProgress.finalizedThroughIndex` and retain complete pending command deliveries and external requests.
   - [`recordOriginalCommandOutcomeTx.ts:45-144`](../../../packages/system-worker/src/AggregateChain/recordOriginalCommandOutcomeTx.ts#L45-L144) — validates admitted identity and predecessor, stores outcome and finalizedThroughIndex, and inserts complete pending deliveries; identical retained outcomes return before another write.
9. Independently publish complete model/external output into immutable version history and fanout.
   - [`AggregateVersionChain.ts:469-499`](../../../packages/system-worker/src/AggregateVersionChain/AggregateVersionChain.ts#L469-L499) — awaits the Archive append and advances the published head under alarm protection for Actor and Agent fanout.
10. Deliver release-local output to the projection Repo. It skips external requests. Aggregate actor/agent projection Repos commit resources, selected deltas, complete pending publication and `materializationHead` together.
    - [`AggregateVersionChain.ts:112-137`](../../../packages/system-worker/src/AggregateVersionChain/AggregateVersionChain.ts#L112-L137) — stores `actorName` and `userId` separately from `acknowledgedAggregateIndex`. It validates the incoming `actorVersion` and derives that version from the bound Aggregate release when building the recipient key.
    - [`AggregateVersionChain.ts:299-335`](../../../packages/system-worker/src/AggregateVersionChain/AggregateVersionChain.ts#L299-L335) — reads retained evaluated commands in bounded aggregateIndex order for delivery and catch-up.
    - [`aggregateProjectionDbConfig.ts:8-15`](../../../packages/system-worker/src/aggregateProjection/aggregateProjectionDbConfig.ts#L8-L15) — declares the projection materialization head as `singletonId`, `aggregateIndex` and `dispositionChainHash`.
    - [`applyEvaluatedCommandsTx.ts:101-146`](../../../packages/system-worker/src/aggregateProjection/applyEvaluatedCommands/applyEvaluatedCommandsTx.ts#L101-L146) — retains complete selected publication and advances singleton materializationHead slot 1 in the resource transaction.
11. Atomically retain each public exposed command and its optional private resolution in AggregateActorVersionChain, then acknowledge the one complete publication before broadcast/reconnect.
    - [`AggregateActorHistory.ts`](../../../packages/system-worker/src/AggregateActorVersionChain/AggregateActorHistory.ts) — compares joined resolution-or-null on retry and inserts both Actor relations in the same transaction; insertion seals resolution absence as well as presence.
    - [`aggregateSessionChainDbConfig.ts:11-54`](../../../packages/system-worker/src/aggregateSessionChain/aggregateSessionChainDbConfig.ts#L11-L54) — gives `commandResolutions` its parent position, required producer/session/full-claims fields, nullable failure and unique Node/push association.

AggregateActorVersionRepo publishes `exposedCommandOutbox` with five public fields
and nullable `commandResolution`. Private recovery reads the Actor Chain's local
resolution relation bounded by the captured aggregate position. One browser command
stream still carries selected deltas and recipient-filtered nullable failure;
there is no independent resolution delivery or AggregateVersionChain private lookup.
AggregateAgentVersionRepo publishes a complete five-field public command in
`exposedCommandOutbox`: `aggregateIndex`, canonical `id`, `commandName`, selected
`delta` and `dispositionChainHash`. Resources, checkpoint and this pending row
commit together. AggregateAgentVersionChain retains that same immutable public
command; it has no private `commandResolutions`. Equal retries acknowledge the
retained command without rewriting it, while conflicting retries or a gap refuse
the entire append transaction. Publication acknowledgement deletes only the
projection's pending row. The Chain's fixed Node Repo acknowledgement advances
without deleting retained public history.

- [`aggregateProjectionDbConfig.ts:32-43`](../../../packages/system-worker/src/aggregateProjection/aggregateProjectionDbConfig.ts#L32-L43) — composes the Agent pending row from the five public command fields and declares its materialization checkpoint.
- [`decodeAgentOutboxPublication.ts:8-20`](../../../packages/system-worker/src/aggregateProjection/decodeAgentOutboxPublication.ts#L8-L20) — decodes the complete frozen public publication without private resolution reconstruction.
- [`aggregateAgentVersionChainDbConfig.ts`](../../../packages/system-worker/src/AggregateAgentVersionChain/aggregateAgentVersionChainDbConfig.ts) — gives the Agent Chain only public history and its fixed Node Repo acknowledgement.
- [`appendExposedCommands.ts:40-118`](../../../packages/system-worker/src/AggregateAgentVersionChain/appendExposedCommands.ts) — validates the exact source key, compares retained input and enforces contiguous public insertion in one transaction.
- [`aggregateExposedCommandsTable.ts:10-19`](../../../packages/core/src/aggregateSession/aggregateExposedCommandsTable.ts#L10-L19) — declares the public Aggregate command fields independently of Actor private resolution.

AggregateAgentVersionChain delivers its retained public history to the backend AggregateAgentNodeRepo. [Agent execution](./AgentExecution.md) describes checkpoint installation and subsequent delivery.

## External work and recovery

AggregateChain freezes each assignment with the parent's original outcome and
delivers it to the pinned AggregateVersionRepo. The version repo records the
external outcome, builds and stores the ordinary continuation, and calls
`admitExternalContinuation`. AggregateChain validates the assignment and admits
the command at the next Aggregate index. An exact redelivery obtains its original
index even when the local command suffix has been compacted. The version repo
retains a verified conflict for inspection.

- [Invocation execution and recovery](../../../packages/system-worker/src/externalOperations/invocationRunner.ts)
- [Aggregate continuation admission](../../../packages/system-worker/src/AggregateChain/admitExternalContinuation.ts)

Lost original replies recover complete pending VersionChain publication or immutable
VersionChain history after publication deletion. Both contain the same frozen external
IDs and descriptions. There is no second admission-Chain output queue or reverse
confirmation RPC. Missing/unavailable history fails without reevaluation. Replay
exposes only the finalized input prefix and never schedules requests. Activation
retains bounded catch-up and checkpoint-ahead startup after a lost reply. Selected
snapshots, exact private completion and client frames keep their existing boundaries.

- [`readEvaluatedCommand.ts:7-15`](../../../packages/owner-release-worker/src/AggregateVersionRepo/readEvaluatedCommand/readEvaluatedCommand.ts#L7-L15) — requires the complete retained evaluation returned by findEvaluatedCommand and refuses missing committed output.

The outcome-retention simplification changes only AggregateChain's fixed schema and
requires empty AggregateChain storage; no reset or compatibility path is supplied.
Completed [Plan 214](../../archive/plans/214-plan-service-ordered-operations-and-finalized-at.md)
applies ServiceChain commands.outcome and the ordered operation union; completed
[Plan 219](../../archive/plans/219-plan-service-external-operation-outbox.md)
records its separate six-field pending external invocation model. Their Service
verification covers ServiceChain and ServiceVersionRepo.

The materializationHead naming cutover also requires empty AggregateVersionRepo,
AggregateActorVersionRepo and AggregateAgentVersionRepo storage. The ServiceVersionRepo
and ServiceActorVersionRepo heads use the same name with serviceIndex and also require
empty storage. No reset or migration is supplied; historical Chain checkpoint readers
and public wire values are unchanged.

The complete Aggregate value is `IEvaluatedAggregateCommand`, with canonical `id`, full
admitted input, `outcome: { result: Success | Failure, finalizedAt }`, ordered
operations and `dispositionChainHash`. AggregateChain records its original
outcome and complete pending assignments. Each external assignment retains
the immediate parent's `parentAggregateIndex` and its `aggregateVersion`.

A continuation that emits more work becomes the immediate parent of that work. Replay
preserves the admitted source release while producing release-local output.

- [`evaluatedAggregateCommand.ts:12-44`](../../../packages/system-worker/src/AggregateVersionChain/evaluatedAggregateCommand.ts#L12-L44) — defines full admitted input, outer outcome and the compact operation union.
- [`recordOriginalCommandOutcomeTx.ts:45-144`](../../../packages/system-worker/src/AggregateChain/recordOriginalCommandOutcomeTx.ts#L45-L144) — compares admitted input and original outcome, then retains finalization progress and complete pending deliveries together.

## Admission retention and focused workflows

AggregateChain is bound to `{ systemId, aggregateName, aggregateId }`. Its synchronous page admission verifies Node IDs and frozen producer checkpoints independently of history. Non-Node producers compare exact retained retries before current declaration validation. Fresh commands validate authority and payload before append. A later invalid page member rolls back all new admission in that page. Retained input/position is immutable; nullable original `outcome` is separate from admission equality. Flat row codecs store inactive provenance columns as SQL null and reconstruct absent logical fields, refusing contradictory variants. Actor producer positions remain unique by Node/push pair.

- [`admitFromAggregateNodeTx.ts:65-86`](../../../packages/system-worker/src/AggregateChain/admitFromAggregateNode/admitFromAggregateNodeTx.ts#L65-L86) — records the last push position and command ID for a fresh append.
- [`evaluatedAggregateCommand.ts:106-165`](../../../packages/system-worker/src/AggregateVersionChain/evaluatedAggregateCommand.ts#L106-L165) — reconstructs canonical provenance branches and refuses contradictory inactive columns.

Admission, AggregateVersionRepo resource/output commitment, AggregateChain original outcome retention, destination admission acknowledgement and selected-history publication remain independent durable facts. `AggregateChain.executeDirectSystemCommand` waits for each external continuation and its external descendants to be evaluated before returning the original command’s `outcome`. Finalized-prefix replay preserves the admitted source release while each receiving release materializes its own evaluation; it starts no provider request. [executeAggregateCommand](./executeAggregateCommand.md) owns exact evaluation/history recovery, [SelectedViews](./SelectedViews.md) owns projection/session publication, and [DeliveryAndRecovery](./DeliveryAndRecovery.md) owns external observations, frozen command delivery and durable fanout. The [pre-consolidation AggregateChain report](https://github.com/morgs32/zerospin/blob/79c1824b1a0353f770211851c0bfe1cc54d0ba46/packages/system-worker/src/AggregateChain/README.md) preserves dated Plan 213 evidence and its fixture/provider/authentication limits.

## Aggregate command progress

AggregateChain stores `admittedThroughIndex`, `finalizedThroughIndex` and
`compactedThroughIndex` in singleton slot 1 of `commandProgress`. Activation
initializes each index to zero and preserves it on reconstruction. Admission
advances `admittedThroughIndex` with the new command and producer checkpoint.
Original outcome retention advances `finalizedThroughIndex` with the outcome
and pending work. Compaction advances `compactedThroughIndex` as it deletes the
finalized prefix covered by replay acknowledgements and durable publication.
A missing progress row fails with `aggregate-command-progress-missing`. The fixed
schema requires empty affected AggregateChain storage.

- [`aggregateChainDbConfig.ts:14-22`](../../../packages/system-worker/src/AggregateChain/aggregateChainDbConfig.ts#L14-L22) — declares the singleton and its three progress indexes.
- [`enrollAggregateReleases.ts:28-38`](../../../packages/system-worker/src/AggregateChain/enrollAggregateReleases/enrollAggregateReleases.ts#L28-L38) — inserts slot 1 with all indexes at zero and preserves an existing row.
- [`appendAggregateCommand.ts:18-58`](../../../packages/system-worker/src/AggregateChain/appendAggregateCommand.ts#L18-L58) — checks progress, bounds the next index and advances admission with the new command.
- [`recordOriginalCommandOutcomeTx.ts:74-144`](../../../packages/system-worker/src/AggregateChain/recordOriginalCommandOutcomeTx.ts#L74-L144) — requires the immediate finalized predecessor and retains the outcome and pending work.
- [`compactAggregateHistory.ts:24-54`](../../../packages/system-worker/src/AggregateChain/compactAggregateHistory.ts#L24-L54) — uses confirmed publication and each owed replay position to bound deletion and update compacted progress.

## Independent admission checkpoints

AggregateNode and ServiceNode retain each idless original with its Session coordinates and private push position. The receiving Chain checks the frozen producer binding and rejects a gap with `expectedPushIndex`. Its per-Node checkpoint survives command compaction. A final command carries the canonical ID to each entitled Node. Live delivery and reconnect also include the private push position for the originating Node. That Node stores the assigned ID on the matching original in the same transaction as the final, then reports the execution result to its originating Session by `sessionId` and `sessionIndex`. The admission reply alone leaves execution pending.

- [`aggregateNodePushIndex.ts`](../../../packages/system-worker/src/AggregateChain/admitFromAggregateNode/aggregateNodePushIndex.ts) — checks the durable producer binding and records its assigned ID and push position inside admission.
- [`appendAggregateCommand.ts`](../../../packages/system-worker/src/AggregateChain/appendAggregateCommand.ts) — commits the command and logical admission position atomically.

## Direct System invocation

Each call to `AggregateChain.executeDirectSystemCommand` starts a fresh admission. Its private `#admitDirectSystemCommand` validates the input and calls `admitDirectSystemAggregateCommandTx` under the original-delivery lease. In that transaction, `appendAggregateCommand` assigns `cmd_<aggregateName>_<uuidv7>`, inserts the admitted command, and advances `commandProgress.admittedThroughIndex` and `commandProgress.lastUuidV7` together.

- [`admitDirectSystemAggregateCommandTx.ts`](../../../packages/system-worker/src/AggregateChain/admitDirectSystemAggregateCommandTx.ts) checks the Aggregate address and prepares the command for admission.
- [`appendAggregateCommand.ts`](../../../packages/system-worker/src/AggregateChain/appendAggregateCommand.ts) assigns the UUIDv7 using the Chain’s committed progress.
- [`executeSystemAggregateCommand.ts`](../../../packages/system-worker/src/executeSystemAggregateCommand/executeSystemAggregateCommand.ts) — calls the bound AggregateChain’s `executeDirectSystemCommand` and decodes the returned parent outcome.
