---
title: Service Command Execution
updated: 2026-12-19
sources:
  - path: packages/system-worker/src/ServiceChain/ServiceChain.ts
    sha: ce1b168de647434b55240f8362e941b88c78f9b3
    lines: 150-846
  - path: packages/system-worker/src/ServiceChain/readPendingServiceCommand.ts
    sha: d4f2b7be266794dd2c9044d793a968f163e6c4f4
    lines: 1-23
  - path: packages/system-worker/src/ServiceChain/executeCommandsThrough/executeCommandsThrough.ts
    sha: c6da0151ec6ae6a2451ea9013ef609b2f7724266
    lines: 1-34
  - path: packages/owner-release-worker/src/ServiceVersionRepo/executeCommand/executeCommand.ts
    sha: f91a38004c1424c8f4ba3b99dbcbf5dbe1e8257f
    lines: 1-105
  - path: packages/owner-release-worker/src/ServiceVersionRepo/materializeCommandTx.ts
    sha: 6b38194ce4f1548d97a371d6c42844aa2a5a3f55
    lines: 1-55
  - path: packages/owner-release-worker/src/ServiceVersionRepo/utils/retainEvaluatedCommandTx.ts
    sha: 9dcdc5a1a32fa089101ad7b6dd719ae282d72c22
    lines: 1-43
  - path: packages/system-worker/src/ServiceChain/recordOriginalCommandOutcomeTx.ts
    sha: a7027d2037e1643020b1f9cdbf3c1363a52690e7
    lines: 1-142
  - path: packages/system-worker/src/makeOutboxQueue/makeOutboxQueue.ts
    sha: 1d88a6f82c5b13ea85492cd7b951f84b4f61c060
    lines: 1-349
  - path: packages/system-worker/src/externalOperations/makeInvocationDispatch.ts
    sha: 7008eab5ec9dafab1d3f69be79aa57e731e07e04
    lines: 1-129
  - path: packages/core/src/contracts/externalExecution/executeExternalRequest.ts
    sha: 6fbe146b858fa4254a5350ab1e01d8386502d45c
    lines: 1-24
  - path: packages/system-worker/src/ServiceChain/admitExternalContinuation.ts
    sha: fe24c7cfd1dc540c984c45c45fcb88bfbdb76764
    lines: 1-191
  - path: packages/owner-release-worker/src/ServiceVersionRepo/utils/resolveServiceExecution.ts
    sha: abdf5a5e3a8db5f6aab959be240e0fe85ffff07e
    lines: 1-159
  - path: packages/owner-release-worker/src/ServiceVersionRepo/utils/makeEvaluatedServiceCommand.ts
    sha: 46d4336deb1b962729b5816247e2bc28626f160f
    lines: 1-46
  - path: packages/system-worker/src/ServiceVersionChain/evaluatedServiceCommand.ts
    sha: c19213272996d8f07bf79fe53943ddf691f3b8f3
    lines: 1-198
  - path: packages/core/src/contracts/CommandOutcomeSchema.ts
    sha: e6c7d66d7a6e54748326887c7c515a9aa70edd7c
    lines: 1-18
  - path: packages/owner-release-worker/src/ServiceVersionRepo/utils/prepareServiceOutput.ts
    sha: 22c848ca9ab0ad2c08eefa12cd11a24e353442c6
    lines: 1-59
  - path: packages/owner-release-worker/src/ServiceVersionRepo/utils/readServiceOccurrenceTx.ts
    sha: 459c90388fcf2bfec74624930bc2e8d844447831
    lines: 1-72
  - path: packages/owner-release-worker/src/ServiceVersionRepo/utils/executeServiceOccurrence.ts
    sha: b16fa25696e036f0b75099b109e3c401240a4900
    lines: 1-151
  - path: packages/owner-release-worker/src/ServiceVersionRepo/ServiceVersionRepo.ts
    sha: e422f85a61e93552ddbdf4fca67209c384639554
    lines: 1-468
  - path: packages/system-worker/src/ServiceVersionChain/appendEvaluatedCommandsTx.ts
    sha: deeeb8e1d634ddc87def540b66a90cfce53f9143
    lines: 1-195
  - path: packages/core/src/outbox/makeOutboxDelivery.ts
    sha: e95196975ed354617da541935d2b5ecbd51ebd52
    lines: 1-345
  - path: packages/owner-release-worker/src/ServiceVersionRepo/findEvaluatedCommand.ts
    sha: 268494caa85a524be01b89ecc3ee0c6a19937419
    lines: 1-72
  - path: packages/system-worker/src/ServiceChain/readReplayCommandsPage.ts
    sha: b328bfb26e068633956372faee054c2fd9339747
    lines: 1-70
  - path: packages/system-worker/src/ServiceChain/serviceChainDbConfig.ts
    sha: e0573bacadae731bef48cc837a3670586cb9a797
    lines: 130-151
  - path: packages/system-worker/src/ServiceVersionChain/ServiceVersionChain.ts
    sha: 32a2885179a7b6440aac91a49b34c6940ff11948
    lines: 1-722
  - path: packages/system-worker/src/serviceProjection/prepareServiceProjectionOccurrence.ts
    sha: 5405e823fbfac5363df90006c471f692c976b847
    lines: 1-71
  - path: packages/system-worker/src/serviceProjection/applyServiceProjectionCommandsTx.ts
    sha: 717818f7ab4092629f8ede39256a37670b9da93e
    lines: 1-126
  - path: packages/system-worker/src/serviceProjection/applyEvaluatedCommandsTx.ts
    sha: d048307bba615beb726875b019ff950eb8c8d006
    lines: 1-74
  - path: packages/system-worker/src/ServiceAgentVersionChain/serviceAgentVersionChainDbConfig.ts
    sha: 28b66546dc20d2939e5d3bfec5023d75f82550a0
    lines: 1-13
  - path: packages/core/src/contracts/CommandSchema.ts
    sha: a0e5b74eadab8851699bfa912359b15280b40a9d
    lines: 1-215
  - path: packages/owner-release-worker/src/ServiceVersionRepo/utils/evaluateServiceCommand.ts
    sha: 4b4fc7a93d4a14aba6ecd78f37d5644300abb7c3
    lines: 1-55
  - path: packages/system-worker/src/externalOperations/resolveWorkContract.ts
    sha: 5746d5b653948378f462a85501e7f2c3619059cb
    lines: 1-30
  - path: packages/system-worker/src/executeDirectServiceCommand/executeDirectServiceCommand.ts
    sha: 74293521842cec50537072d64460bd2873922b9b
    lines: 1-46
  - path: packages/system-worker/src/externalOperations/invocationRunner.ts
    sha: 0bcaf51ecb420a522c8b54e9547dceed4bda512f
    lines: 1-312
  - path: packages/owner-release-worker/src/OwnerReleaseWorker.ts
    sha: 3372cd2bfa3ccec5cf5553bfde176998e5d45820
    lines: 39-112
  - path: packages/owner-release-worker/src/ServiceReleaseWorker.ts
    sha: a7592d5bd7ee2a99a2b54991bb4fcebbf4ab1955
    lines: 127-334
  - path: packages/system-worker/src/ServiceVersionRepo/getServiceVersionRepo.ts
    sha: 979204a639601c53b76ae90012be453bc032272a
    lines: 7-28
  - path: packages/system-worker/src/ServiceVersionRepo/types.ts
    sha: 93045852e62b2dadf8ad47512c636a34e89b9474
    lines: 15-59
  - path: packages/system-worker/src/ownerOperations/bindReleaseRepoNamespace.ts
    sha: 8ca0dd7de0248860ad75b63280610efe5014336b
    lines: 47-77
  - path: packages/system-worker/src/commandOperations/admitRecordedCommand.ts
    sha: 9eda018b4bc725502b0405d942c679d44f2af8dd
    lines: 111-139
  - path: packages/owner-release-worker/src/ownerReply.ts
    sha: 4379e24feaf3ff1a8a60a118f7171c78772564f0
    lines: 2-7
---

ServiceVersionRepo evaluates admitted commands and commits current resources,
`materializationHead` and one complete pending evaluated command together.
ServiceVersionChain retains that immutable evaluated history across local command rows and ServiceVersionArchive ranges. ServiceChain owns
the local admitted-input suffix, original finalization, complete pending command
deliveries and ordered external assignments. It reads compacted commands from a ServiceVersionChain with acknowledged publication coverage. In a split deployment the stable System Worker hosts ServiceChain, and each registered `ServiceReleaseWorker` hosts its ServiceVersionRepo, ServiceVersionChain and ServiceVersionArchive.
The pinned ServiceVersionRepo executes and recovers its external invocations. Only ServiceChain’s original-command outbox calls `deliverServiceCommands`. A recorded command’s sender reads its evaluation separately with `awaitEvaluatedCommand`.

- [`types.ts:30-49`](../../../packages/system-worker/src/ServiceVersionRepo/types.ts#L30-L49) — separates original delivery from the shared ServiceVersionRepo interface.
- [`admitRecordedCommand.ts:111-124`](../../../packages/system-worker/src/commandOperations/admitRecordedCommand.ts#L111-L124) — reads the evaluated command at the admitted `serviceIndex` and checks its `id`.

## Trigger

1. Admission, explicit bounded execution or recovery drives ServiceChain's original-delivery queue.
   - [`ServiceChain.ts:676-691`](../../../packages/system-worker/src/ServiceChain/ServiceChain.ts#L676-L691) — passes the original outbox and optional `serviceIndex` to `executeCommandsThrough`.
   - [`ServiceChain.ts:743-751`](../../../packages/system-worker/src/ServiceChain/ServiceChain.ts#L743-L751) — wakes original delivery after Service Node admission.
2. Select the oldest admitted command whose retained original `outcome` is null.
   - [`readPendingServiceCommand.ts:6-22`](../../../packages/system-worker/src/ServiceChain/readPendingServiceCommand.ts#L6-L22) — reads the earliest pending position, optionally bounded by the requested index.
   - [`ServiceChain.ts:425-437`](../../../packages/system-worker/src/ServiceChain/ServiceChain.ts#L425-L437) — reads one pending row and reconstructs the admitted command.

```mermaid
sequenceDiagram
  autonumber
  participant ServiceChain
  participant executeCommandOutbox
  participant ServiceReleaseWorker
  participant ServiceVersionRepo
  participant external
  Note over executeCommandOutbox,ServiceReleaseWorker: Split deployment, one call per delivery
  ServiceChain->>executeCommandOutbox: executeCommandOutbox.drain(...)
  executeCommandOutbox->>ServiceReleaseWorker: worker.deliverServiceCommands(...)
  ServiceReleaseWorker->>ServiceVersionRepo: namespace.getByName(...).deliverCommands(...)
  ServiceVersionRepo-->>ServiceReleaseWorker: evaluated commands and telemetry
  ServiceReleaseWorker-->>executeCommandOutbox: complete evaluated original
  executeCommandOutbox->>ServiceChain: storage.acknowledge(...)
  ServiceChain->>ServiceVersionRepo: repo.enqueueInvocation(assignment)
  ServiceVersionRepo-->>ServiceChain: acknowledgedEnqueueIndex
  ServiceVersionRepo->>external: external.request({ payload, serviceApis })
  external-->>ServiceVersionRepo: provider response or failure
  ServiceVersionRepo->>ServiceVersionRepo: buildExternalContinuation(release, { ...assignment, externalOutcome })
  ServiceVersionRepo->>ServiceChain: chain.admitExternalContinuation(submission)
  ServiceChain->>executeCommandOutbox: executeCommandOutbox.wake()
  ServiceChain-->>ServiceVersionRepo: serviceIndex
  executeCommandOutbox->>ServiceReleaseWorker: worker.deliverServiceCommands(...)
  ServiceReleaseWorker->>ServiceVersionRepo: namespace.getByName(...).deliverCommands(...)
  ServiceVersionRepo-->>ServiceReleaseWorker: evaluated commands and telemetry
  ServiceReleaseWorker-->>executeCommandOutbox: evaluated ordinary continuation
  executeCommandOutbox->>ServiceChain: storage.acknowledge(...)
```

## Annotated workflow steps

1. Progress originals through the captured admitted checkpoint.
   - [`executeCommandsThrough.ts:19-33`](../../../packages/system-worker/src/ServiceChain/executeCommandsThrough/executeCommandsThrough.ts#L19-L33) — computes the bounded prefix and refuses an incomplete requested position after draining.
2. ServiceChain supplies `systemId` and `serviceName`. The admitted command supplies `serviceVersion`.
   - [`ServiceChain.ts:458-467`](../../../packages/system-worker/src/ServiceChain/ServiceChain.ts#L458-L467) — binds the single pending command’s release to this delivery.
   - [`ServiceChain.ts:259-284`](../../../packages/system-worker/src/ServiceChain/ServiceChain.ts#L259-L284) — calls `repo.deliverCommands(commands)` locally or `worker.deliverServiceCommands(key, commands)` remotely.
3. ServiceReleaseWorker checks the release and calls the local Repo.
   - [`ServiceReleaseWorker.ts:323-334`](../../../packages/owner-release-worker/src/ServiceReleaseWorker.ts#L323-L334) — derives the physical Repo name and calls `deliverCommands`.
   - [`ServiceVersionRepo.ts:464-468`](../../../packages/owner-release-worker/src/ServiceVersionRepo/ServiceVersionRepo.ts#L464-L468) — invokes the original-command subscriber inside ServiceVersionRepo.
   - [`executeCommand.ts:44-99`](../../../packages/owner-release-worker/src/ServiceVersionRepo/executeCommand/executeCommand.ts#L44-L99) — recovers committed retries and catches up predecessors outside the execution permit.
4. Return the complete original evaluation after materialization commits.
   - [`retainEvaluatedCommandTx.ts:16-39`](../../../packages/owner-release-worker/src/ServiceVersionRepo/utils/retainEvaluatedCommandTx.ts#L16-L39) — inserts pending publication and advances the materialization head in the resource transaction.
5. ServiceReleaseWorker returns only the result and telemetry.
   - [`ownerReply.ts:2-7`](../../../packages/owner-release-worker/src/ownerReply.ts#L2-L7) — disposes the Repo reply locally.
6. Acknowledge the reply with the original outcome and pending work.
   - [`recordOriginalCommandOutcomeTx.ts:49-139`](../../../packages/system-worker/src/ServiceChain/recordOriginalCommandOutcomeTx.ts#L49-L139) — checks identity and predecessor order before retaining the outcome and complete pending deliveries.
7. ServiceChain delivers the next contiguous assignment to the pinned release.
   - [`getServiceVersionRepo.ts:27-28`](../../../packages/system-worker/src/ServiceVersionRepo/getServiceVersionRepo.ts#L27-L28) — calls `worker.enqueueServiceInvocation(key, assignment)` for the pinned remote Service release.
   - [`ServiceReleaseWorker.ts:272-279`](../../../packages/owner-release-worker/src/ServiceReleaseWorker.ts#L272-L279) — enqueues the assignment on the local Repo and forwards its result and telemetry.
8. ServiceVersionRepo acknowledges durable enqueue and starts that ID independently of other invocations.
   - [`enqueueInvocation`](../../../packages/system-worker/src/externalOperations/invocationRunner.ts#L292-L306) — checks the release cursor, commits the invocation and starts it in the background.
9. Claim the ID and invoke the authored request with the frozen payload and declared Service API methods.
   - [`requestInvocation`](../../../packages/system-worker/src/externalOperations/invocationRunner.ts#L102-L123) — passes the external contract name to `readExternalServiceApi` for per-method reads.
10. Record the external outcome. Recovery uses this observation if execution stops before mapping.
    - [`run`](../../../packages/system-worker/src/externalOperations/invocationRunner.ts#L185-L200) — persists the response or request failure and marks the row observed.
11. Select the registered branch and store the complete ordinary System command and any payload failure.
    - [`run`](../../../packages/system-worker/src/externalOperations/invocationRunner.ts#L201-L229) — maps the saved observation, binds the parent position and persists the exact submission.
12. ServiceVersionRepo calls `admitExternalContinuation` with the stored submission.
    - [`run`](../../../packages/system-worker/src/externalOperations/invocationRunner.ts#L234-L265) — sends the saved command and retains a verified content conflict for this ID.
13. Wake original execution after the admission transaction.
    - [`admitExternalContinuation`](../../../packages/system-worker/src/ServiceChain/admitExternalContinuation.ts#L133-L138) — holds the original outbox producer lease and schedules the wake around admission.
14. ServiceVersionRepo deletes the stored submission after validating the returned `serviceIndex` exceeds `parentServiceIndex`. An invalid acknowledgement leaves the submission available for redelivery.
    - [`ServiceChain.admitExternalContinuation`](../../../packages/system-worker/src/ServiceChain/admitExternalContinuation.ts#L133-L191) — returns the admitted index, recovers an exact duplicate from local or published history and rejects different content.
15. Route the admitted continuation to its emitting Service release.
    - [`ServiceChain.ts:458-467`](../../../packages/system-worker/src/ServiceChain/ServiceChain.ts#L458-L467) — uses the same private delivery lookup for the continuation’s `serviceVersion`.
16. Deliver the ordinary continuation for original execution.
    - [`executeServiceOccurrence.ts:45-67`](../../../packages/owner-release-worker/src/ServiceVersionRepo/utils/executeServiceOccurrence.ts#L45-L67) — returns a construction failure before invocation lookup when the payload is SQL `NULL`.
17. Return the evaluated continuation with its own outcome and operations.
    - [`makeEvaluatedServiceCommand.ts:20-42`](../../../packages/owner-release-worker/src/ServiceVersionRepo/utils/makeEvaluatedServiceCommand.ts#L20-L42) — preserves admitted input and adds the release-local outcome and disposition hash.
18. ServiceReleaseWorker forwards that evaluation and telemetry.
    - [`ServiceReleaseWorker.ts:323-334`](../../../packages/owner-release-worker/src/ServiceReleaseWorker.ts#L323-L334) — uses `ownerReply` for the continuation just as for its parent.
19. Retain the continuation’s original outcome in ServiceChain.
    - [`ServiceChain.ts:439-449`](../../../packages/system-worker/src/ServiceChain/ServiceChain.ts#L439-L449) — records the execution reply through `recordOriginalCommandOutcomeTx`.

## Complete output, time and publication

`IEvaluatedServiceCommand` retains the complete admitted input, canonical `id`,
original `serviceVersion`, `serviceIndex`, `outcome`, `dispositionChainHash` and one
ordered union of model, command and external operations. The evaluating release is
bound by the VersionRepo/VersionChain identity. `outcome` contains
`{ result: Success | Failure, finalizedAt }`; its tag is `outcome.result._tag`.
Sparse authored `operationIndex` values remain unchanged when replay omits outgoing
command/external emissions. Model members derive command identity from the parent;
each external assignment records the parent’s `serviceIndex` as `parentServiceIndex`
and the emitting `serviceVersion`. If a continuation emits further work, its own
admitted position becomes the parent of that assignment.

- [`evaluatedServiceCommand.ts:13-45`](../../../packages/system-worker/src/ServiceVersionChain/evaluatedServiceCommand.ts#L13-L45) — declares the three operation branches and the complete evaluated-command envelope.
- [`CommandOutcomeSchema.ts:5-17`](../../../packages/core/src/contracts/CommandOutcomeSchema.ts#L5-L17) — retains the tagged result separately from the shared outer finalization timestamp.
- [`prepareServiceOutput.ts:24-59`](../../../packages/owner-release-worker/src/ServiceVersionRepo/utils/prepareServiceOutput.ts#L24-L59) — preserves authored positions while dropping outgoing commands/external work before preparation during replay.
- [`readServiceOccurrenceTx.ts:49-68`](../../../packages/owner-release-worker/src/ServiceVersionRepo/utils/readServiceOccurrenceTx.ts#L49-L68) — samples Effect Clock for fresh originals or reuses retained `outcome.finalizedAt` during replay.
- [`executeServiceOccurrence.ts:48-78`](../../../packages/owner-release-worker/src/ServiceVersionRepo/utils/executeServiceOccurrence.ts#L48-L78) — freezes evaluation wall time across payload adaptation, guards, programs and application inside the business savepoint.

Publication is independent of the original RPC return. ServiceVersionRepo arms its
complete publication before execution, wakes it afterward, and deletes pending
publication only after ServiceVersionChain acknowledgement. ServiceVersionChain
compares full immutable retries using local rows or Archives; equal hashes alone cannot establish equal output. Its local commit acknowledges publication without waiting for archival. Archive delivery has one independent cursor; only its durable acknowledgement permits physical relocation of the covered local rows. Slow or new projection subscribers still read the complete logical history. [Version Chain Archives](./VersionChainArchives.md) owns those storage and recovery boundaries.
ServiceChain retains the original outcome rather than another operation history.
An exact repeated original outcome returns before pending insertion and therefore
cannot recreate settled requests.

- [`ServiceVersionRepo.ts:222-237`](../../../packages/owner-release-worker/src/ServiceVersionRepo/ServiceVersionRepo.ts#L222-L237) — delivers pending evaluations to the local ServiceVersionChain with `appendEvaluatedCommands`.
- [`ServiceVersionRepo.ts:240-271`](../../../packages/owner-release-worker/src/ServiceVersionRepo/ServiceVersionRepo.ts#L240-L271) — holds publication recovery during execution and schedules publication independently of the original reply.
- [`ServiceVersionChain.ts:544-650`](../../../packages/system-worker/src/ServiceVersionChain/ServiceVersionChain.ts#L544-L650) — compares full retained evaluated output at old positions before inserting the new suffix.
- [`makeOutboxDelivery.ts:288-296`](../../../packages/core/src/outbox/makeOutboxDelivery.ts#L288-L296) — decodes a successful receiver envelope before invoking local acknowledgement.
- [`makeOutboxQueue.ts:225-237`](../../../packages/system-worker/src/makeOutboxQueue/makeOutboxQueue.ts#L225-L237) — deletes exactly the acknowledged publication page in one synchronous transaction.
- [`recordOriginalCommandOutcomeTx.ts:49-64`](../../../packages/system-worker/src/ServiceChain/recordOriginalCommandOutcomeTx.ts#L49-L64) — compares complete admitted input and exact retained outcome before any repeated work insertion.

## Service history compaction

ServiceChain deletes finalized command rows once every listed release covers the prefix and at least one ServiceVersionChain has acknowledged publication through it.

- [`compactServiceHistory.ts`](../../../packages/system-worker/src/ServiceChain/compactServiceHistory.ts) — advances the compaction boundary and deletes covered rows in one transaction.
- [`executeDirectServiceCommand.ts:34-46`](../../../packages/system-worker/src/executeDirectServiceCommand/executeDirectServiceCommand.ts#L34-L46) — returns the originating ServiceVersionRepo's own outcome.

## Recovery and failure boundaries

If the reply is lost after `ServiceVersionRepo` commits, ServiceChain resends the same admitted command at the same `serviceIndex`. `ServiceVersionRepo` compares the delivered input with the committed command. This retry needs no pending-command readback from ServiceChain.

Committed originals recover their exact full evaluation from pending publication or
permanent logical ServiceVersionChain history, including its Archives, without reevaluating the authored program or
allocating replacement outgoing IDs. Missing/conflicting history fails. The replay
source exposes only contiguous admitted positions with retained original outcomes;
a VersionRepo checkpoint ahead of that source prefix does not authorize execution
of the command again.

- [`findEvaluatedCommand.ts:30-67`](../../../packages/owner-release-worker/src/ServiceVersionRepo/findEvaluatedCommand.ts#L30-L67) — selects pending output or exact history and validates its association with admitted input outside SQL/permits.
- [`readReplayCommandsPage.ts:22-70`](../../../packages/system-worker/src/ServiceChain/readReplayCommandsPage.ts#L22-L70) — bounds replay by the oldest command whose original outcome is still null.

Each ServiceChain assignment freezes the payload, release, external contract
name/version, stable ID, parent serviceIndex and next enqueueIndex. A callback
can arrive before its enqueue acknowledgement. In that case the Chain retains
the handoff until that acknowledgement covers it. The pinned ServiceVersionRepo
retains its invocation until the Chain acknowledges the exact stored submission.

- [Service assignment storage](../../../packages/system-worker/src/ServiceChain/serviceChainDbConfig.ts)
- [Ordered enqueue acknowledgements](../../../packages/system-worker/src/externalOperations/makeInvocationDispatch.ts)
- [Per-ID execution](../../../packages/system-worker/src/externalOperations/invocationRunner.ts)

Public business Failure rolls back the business savepoint and retains an empty
operations union. An ordinary program refusal retains the valid encoded payload.
Replay of a SQL `NULL` construction failure advances with the retained failure,
original `outcome.finalizedAt`, and zero operations before resolving any contract.
A valid encoded command whose source Worker establishes provenance advances
with `service-contract-unsupported` if the receiving release lacks its contract.
An unavailable source binding or invalid source input keeps replay pending.

- [`replayCommand.ts:67-115`](../../../packages/owner-release-worker/src/ServiceVersionRepo/replayCommands/replayCommand.ts#L67-L115) obtains source preparation before the receiving Repo opens its transaction.
- [`resolveServiceExecution.ts`](../../../packages/owner-release-worker/src/ServiceVersionRepo/utils/resolveServiceExecution.ts) uses verified source input and ordinary receiving-release lineage.

## Projection boundary and verification

ServiceVersionChain delivers complete retained evaluations to the local Actor projection subscriber and calls `INSTANCE_ROUTER.deliverServiceAgentProjection` for each Agent page. Each projection Repo applies model output at the retained parent time and commits resources, checkpoint and complete selected publication atomically. A lost reply can delay source acknowledgement. Acknowledgement preserves history. [SelectedViews](./SelectedViews.md) owns selected publication, captured snapshots, private Actor progress and selected history for backend Agents. [DeliveryAndRecovery](./DeliveryAndRecovery.md) owns independent subscriber retry and catch-up/enrollment ordering.

- [`ServiceVersionChain.ts:291-301`](../../../packages/system-worker/src/ServiceVersionChain/ServiceVersionChain.ts#L291-L301) — sends the Agent name, Agent version and complete page in one call.

- [`applyServiceProjectionCommandsTx.ts:78-120`](../../../packages/system-worker/src/serviceProjection/applyServiceProjectionCommandsTx.ts#L78-L120) — applies model mutations, selected publication and the checkpoint in the same caller transaction.

Completed Plans 214–219 and 256/257 record their bounded verification separately.
[Plan 196](../../archive/plans/196-plan-service-chain-original-operations-and-external-work.md)
records the completed connected execution-journey verification under Plan 151,
including receipt rollback, empty-drain recovery and external command recovery.
Its production-class Workerd evidence is separate from this source workflow. Authentication,
provider integration and deployed alarm timing
retain their own proof boundaries. Changed fixed schemas require empty affected
storage; no reset, translation or compatibility path is supplied.

## Exact Service execution interpretation

When the receiving bundle lacks the admitted source release, its
ServiceVersionRepo calls the stable ServiceChain with the command ID, position,
and receiving release. ServiceChain reads the finalized command and calls the
pinned source Worker for provenance and any source-side down adapter. The
receiving release supplies Actor exposure, resources, and the execution
contract. Ordinary payloads follow its public contract lineage.

- [`resolveServiceExecution.ts:29-108`](../../../packages/owner-release-worker/src/ServiceVersionRepo/utils/resolveServiceExecution.ts#L29-L108) — validates source contract kind and historical Actor claims before receiving release lookup.
- [`resolveServiceExecution.ts:134-148`](../../../packages/owner-release-worker/src/ServiceVersionRepo/utils/resolveServiceExecution.ts#L134-L148) — enforces ordinary lineage and Agent claims restrictions, then prepares the ordinary invocation.

External request declarations are resolved during settlement on the emitting
release. The admitted continuation follows ordinary command rules during Service
execution and replay. [Delivery and recovery](DeliveryAndRecovery.md)

Actor guards use historical decoded claims; contract guard/program use prepared invocation claims. Continuations use canonical owner reads with no Actor claims. A receiving release retains `service-contract-unsupported` for absent ordinary support only after source declaration, authority and input validation. Missing source provenance, invalid input, incompatible kinds and adapter failures abort without advancing the head; interpreted business Failure advances normally after savepoint rollback.

- [`resolveServiceExecution.ts:109-148`](../../../packages/owner-release-worker/src/ServiceVersionRepo/utils/resolveServiceExecution.ts#L109-L148) — validates ordinary source authority and input before emitting a receiving-release support refusal.
- [`executeServiceOccurrence.ts:99-150`](../../../packages/owner-release-worker/src/ServiceVersionRepo/utils/executeServiceOccurrence.ts#L99-L150) — retains validated support refusals or interpreted failures, while unsupported replay preparation and infrastructure Causes escape.
- [`evaluateServiceCommand.ts:21-55`](../../../packages/owner-release-worker/src/ServiceVersionRepo/utils/evaluateServiceCommand.ts#L21-L55) — preserves policy claims and Actor-visible query authority, then encodes the checked result before applying output.

ServiceVersionChain append retains full immutable evaluated-command equality, including every admitted provenance field and complete outcome/time. Equal disposition hashes cannot excuse changed operation bodies or timestamps. Append checks source identity, sparse operation order, exact model/contract bindings, unique outgoing IDs, empty Failure output and contiguous release-local hash before acknowledgement. Neither projection acknowledgement nor pending publication deletion deletes this history. The source `serviceVersion` remains original admission metadata; the bound VersionChain names the evaluating release.

- [`ServiceVersionChain.ts:544-650`](../../../packages/system-worker/src/ServiceVersionChain/ServiceVersionChain.ts#L544-L650) — compares the complete retained command at each old publication position through local or archived history.
- [`appendEvaluatedCommandsTx.ts:74-195`](../../../packages/system-worker/src/ServiceVersionChain/appendEvaluatedCommandsTx.ts#L74-L195) — validates operation output and the contiguous release-local hash before synchronous history insertion.

[SelectedViews](./SelectedViews.md) contains Service Actor versus Agent materialization, captured snapshots, private-prefix and connection recovery. [DeliveryAndRecovery](./DeliveryAndRecovery.md) contains original-only outgoing work, independent requests and fanout acknowledgements. [RepoLifecycle](./RepoLifecycle.md) contains activation, fixed-prefix catch-up and schema gating. Dated results remain in [Plan 214](../../archive/plans/214-plan-service-ordered-operations-and-finalized-at.md) and the [pre-consolidation ServiceVersionRepo report](https://github.com/morgs32/zerospin/blob/79c1824b1a0353f770211851c0bfe1cc54d0ba46/packages/system-worker/src/ServiceVersionRepo/README.md); no current runtime acceptance is inferred from this source review.

## Service contract extensions

`ServiceVersionRepo.executeServiceOccurrence` applies shared model operations before evaluating the Service release’s extension in the same savepoint and evaluation clock. The extension reads the updated Service models. Its recorded operations follow the shared batch in authored order. A declared failure rolls back both batches before the failure outcome is retained. Original execution prepares outgoing commands and external work. During replay, the originating release reports whether it declared an extension for the command. Only then may the replaying release run its own extension and apply its model operations. Restoration applies retained model operations directly.
