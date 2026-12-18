---
title: Service Command Execution
updated: 2026-12-18
sources:
  - path: packages/system-worker/src/ServiceChain/ServiceChain.ts
    sha: 8294fe3195807b032a756b1342d9d206e73ca14f
    lines: 1-1165
  - path: packages/system-worker/src/ServiceChain/readPendingServiceCommand.ts
    sha: d4f2b7be266794dd2c9044d793a968f163e6c4f4
    lines: 1-23
  - path: packages/system-worker/src/ServiceChain/executeCommandsThrough/executeCommandsThrough.ts
    sha: c6da0151ec6ae6a2451ea9013ef609b2f7724266
    lines: 1-34
  - path: packages/owner-release-worker/src/ServiceVersionRepo/executeCommand/executeCommand.ts
    sha: 5a0e646e610f381c0550c3c9668d59eb66edbe62
    lines: 1-157
  - path: packages/owner-release-worker/src/ServiceVersionRepo/materializeCommandTx.ts
    sha: 048d45a381940ac4d56644a747c8f23bed5e96e4
    lines: 1-78
  - path: packages/owner-release-worker/src/ServiceVersionRepo/utils/retainEvaluatedCommandTx.ts
    sha: 9dcdc5a1a32fa089101ad7b6dd719ae282d72c22
    lines: 1-43
  - path: packages/system-worker/src/ServiceChain/recordOriginalCommandOutcomeTx.ts
    sha: a7027d2037e1643020b1f9cdbf3c1363a52690e7
    lines: 1-142
  - path: packages/system-worker/src/makeRecoveryRegistry/makeDeliveryDrain.ts
    sha: f5126c13aa34ad387491536fa3e21c46455d9358
    lines: 1-106
  - path: packages/system-worker/src/makeOutboxQueue/makeOutboxQueue.ts
    sha: d9813277f3d30ed60df15856866f001b2a1da5be
    lines: 1-305
  - path: packages/system-worker/src/externalOperations/makeInvocationDispatch.ts
    sha: 32f1c77f13d5db6e547995f6ed85f0cc1b8add40
    lines: 1-116
  - path: packages/core/src/contracts/externalExecution/executeExternalRequest.ts
    sha: 6fbe146b858fa4254a5350ab1e01d8386502d45c
    lines: 1-24
  - path: packages/system-worker/src/ServiceChain/admitExternalContinuation.ts
    sha: b9b5fa778d4761f15275f8c62d807cbd9174c989
    lines: 1-218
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
    sha: 1ffffca33bf63d60c8dce96c23d3ee42c2901dd9
    lines: 1-513
  - path: packages/system-worker/src/ServiceVersionChain/appendEvaluatedCommandsTx.ts
    sha: deeeb8e1d634ddc87def540b66a90cfce53f9143
    lines: 1-195
  - path: packages/core/src/outbox/makeOutboxDelivery.ts
    sha: 498f48b8ce01bc0b45e7f334275a5d01e514e061
    lines: 1-344
  - path: packages/owner-release-worker/src/ServiceVersionRepo/findEvaluatedCommand.ts
    sha: 268494caa85a524be01b89ecc3ee0c6a19937419
    lines: 1-72
  - path: packages/system-worker/src/ServiceChain/readReplayCommandsPage.ts
    sha: b328bfb26e068633956372faee054c2fd9339747
    lines: 1-70
  - path: packages/system-worker/src/ServiceChain/serviceChainDbConfig.ts
    sha: 81e323402d0296b3f9bccf48331d172969a6cc38
    lines: 1-174
  - path: packages/system-worker/src/ServiceVersionChain/ServiceVersionChain.ts
    sha: d7676026070fbcbeb178094b79eec5992ad84139
    lines: 1-835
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
    sha: 417409dc994c138e56ee6fe2bcc70a2e871995f3
    lines: 1-377
  - path: packages/owner-release-worker/src/OwnerReleaseWorker.ts
    sha: 3372cd2bfa3ccec5cf5553bfde176998e5d45820
    lines: 39-112
  - path: packages/owner-release-worker/src/ServiceReleaseWorker.ts
    sha: 72b86bdcbaa314d88061b75e34385b3933af19af
    lines: 127-190
  - path: packages/system-worker/src/ServiceVersionRepo/getServiceVersionRepo.ts
    sha: 3d7588e3006b6598bb9ce8f1142b18a1e1bcaafc
    lines: 7-13
  - path: packages/system-worker/src/ServiceVersionRepo/types.ts
    sha: cafdf6b448dd30ccf209592222eda520f4fca854
    lines: 15-59
  - path: packages/system-worker/src/ownerOperations/bindReleaseRepoNamespace.ts
    sha: 8ca0dd7de0248860ad75b63280610efe5014336b
    lines: 47-77
  - path: packages/system-worker/src/commandOperations/admitRecordedCommand.ts
    sha: cdac9e294dcc661920015060646a17dce4200c91
    lines: 1-254
---

ServiceVersionRepo evaluates admitted commands and commits current resources,
`materializationHead` and one complete pending evaluated command together.
ServiceVersionChain retains that immutable evaluated history across local command rows and ServiceVersionArchive ranges. ServiceChain owns
the local admitted-input suffix, original finalization, complete pending command
deliveries and ordered external assignments. It reads compacted commands from a ServiceVersionChain with acknowledged publication coverage. In a split deployment the stable System Worker hosts ServiceChain, and each registered `ServiceReleaseWorker` hosts its ServiceVersionRepo, ServiceVersionChain and ServiceVersionArchive.
The pinned ServiceVersionRepo executes and recovers its external invocations. ServiceChain’s original-command outbox is the sole sender to `ServiceVersionRepo.executeCommandSubscriber`. After recorded command admission, the source Chain calls `awaitEvaluatedCommand` directly on the pinned ServiceVersionRepo.

- [`types.ts:30-49`](../../../packages/system-worker/src/ServiceVersionRepo/types.ts#L30-L49) — declares the subscriber’s retry contract and the ordinary Repo interface separately.
- [`admitRecordedCommand.ts:112-125`](../../../packages/system-worker/src/commandOperations/admitRecordedCommand.ts#L112-L125) — waits for the destination release’s evaluated command at the admitted `serviceIndex` and checks its `id`.

## Trigger

1. ServiceChain arms its Repo alarm before committing admission. The alarm starts the original-command outbox. Explicit callers can start or join delivery and await acknowledgement through a fixed `serviceIndex`.
   - [`ServiceChain.ts:1075-1084`](../../../packages/system-worker/src/ServiceChain/ServiceChain.ts#L1075-L1084) — validates the release before running direct admission under `commitWithRecovery`.
   - [`makeDeliveryDrain.ts:54-76`](../../../packages/system-worker/src/makeRecoveryRegistry/makeDeliveryDrain.ts#L54-L76) — registers the alarm operation and checks durable coverage before an explicit caller joins a live delivery or receives the saved failure.
   - [`ServiceChain.ts:639-656`](../../../packages/system-worker/src/ServiceChain/ServiceChain.ts#L639-L656) — passes the requested `serviceIndex` and the original-command outbox to `executeCommandsThrough`.
2. Select the oldest admitted command whose retained original `outcome` is null.
   - [`readPendingServiceCommand.ts:6-22`](../../../packages/system-worker/src/ServiceChain/readPendingServiceCommand.ts#L6-L22) — reads the earliest pending position, optionally bounded by the requested index.
   - [`ServiceChain.ts:413-426`](../../../packages/system-worker/src/ServiceChain/ServiceChain.ts#L413-L426) — reads one pending row and reconstructs its admitted command.

```mermaid
sequenceDiagram
  autonumber
  participant ServiceChain
  participant executeCommandOutbox
  participant ServiceReleaseWorker
  participant ServiceVersionRepo
  participant external
  Note over ServiceChain,executeCommandOutbox: Only the original-command outbox acquires the subscriber
  ServiceChain->>executeCommandOutbox: executeCommandOutbox.drain(...)
  executeCommandOutbox->>ServiceReleaseWorker: binding.getServiceVersionRepo(...)
  executeCommandOutbox->>ServiceVersionRepo: subscriber.receive(...)
  ServiceVersionRepo-->>executeCommandOutbox: complete evaluated original
  executeCommandOutbox->>ServiceChain: storage.acknowledge(...)
  ServiceChain->>ServiceVersionRepo: repo.enqueueInvocation(...)
  ServiceVersionRepo-->>ServiceChain: acknowledgedEnqueueIndex
  ServiceVersionRepo->>external: external.request(...)
  external-->>ServiceVersionRepo: provider response or failure
  ServiceVersionRepo->>ServiceVersionRepo: buildExternalContinuation(...)
  ServiceVersionRepo->>ServiceChain: chain.admitExternalContinuation(...)
  ServiceChain->>ServiceChain: admitExternalContinuationTx(...)
  ServiceChain-->>ServiceVersionRepo: serviceIndex
  executeCommandOutbox->>ServiceReleaseWorker: binding.getServiceVersionRepo(...)
  executeCommandOutbox->>ServiceVersionRepo: subscriber.receive(...)
  ServiceVersionRepo-->>executeCommandOutbox: evaluated ordinary continuation
  executeCommandOutbox->>ServiceChain: storage.acknowledge(...)
```

## Annotated workflow steps

1. An explicit caller waits for original outcomes through the captured admitted checkpoint. Later commands can continue in the background.
   - [`executeCommandsThrough.ts:19-33`](../../../packages/system-worker/src/ServiceChain/executeCommandsThrough/executeCommandsThrough.ts#L19-L33) — computes the bounded prefix and refuses an incomplete requested position after draining.
2. The outbox uses ServiceChain’s private receiver lookup for `{ systemId, serviceName, serviceVersion }`. ServiceChain supplies the first two fields and the admitted command supplies its release version.
   - [`ServiceChain.ts:278-288`](../../../packages/system-worker/src/ServiceChain/ServiceChain.ts#L278-L288) — captures the original-delivery bindings in the Chain constructor.
   - [`bindReleaseRepoNamespace.ts:57-76`](../../../packages/system-worker/src/ownerOperations/bindReleaseRepoNamespace.ts#L57-L76) — selects the matching colocated namespace or routes to the release Worker.
   - [`ServiceReleaseWorker.ts:201-209`](../../../packages/owner-release-worker/src/ServiceReleaseWorker.ts#L201-L209) — checks the release identity before returning its Repo stub.
3. Deliver the single pending command with `subscriber.receive([admittedCommand])`.
   - [`ServiceChain.ts:438-458`](../../../packages/system-worker/src/ServiceChain/ServiceChain.ts#L438-L458) — obtains `executeCommandSubscriber` from the selected receiver for the outbox.
   - [`makeOutboxDelivery.ts:230-247`](../../../packages/core/src/outbox/makeOutboxDelivery.ts#L230-L247) — calls `receive` on that subscriber with the pending rows.
   - [`executeCommand.ts:75-142`](../../../packages/owner-release-worker/src/ServiceVersionRepo/executeCommand/executeCommand.ts#L75-L142) — recovers committed retries and catches up predecessors outside the execution permit.
4. Return the complete original evaluation after materialization commits.
   - [`retainEvaluatedCommandTx.ts:16-39`](../../../packages/owner-release-worker/src/ServiceVersionRepo/utils/retainEvaluatedCommandTx.ts#L16-L39) — inserts pending publication and advances the materialization head in the resource transaction.
5. ServiceChain arms its alarm before recording the original `outcome`, finalized position and frozen outgoing work together.
   - [`recordOriginalCommandOutcomeTx.ts:90-184`](../../../packages/system-worker/src/ServiceChain/recordOriginalCommandOutcomeTx.ts#L90-L184) — persists the original `outcome`, advances the finalized position and inserts the complete pending deliveries.
6. The ServiceChain alarm starts a separate delivery for each release with pending assignments.
   - [`deliver`](../../../packages/system-worker/src/externalOperations/makeInvocationDispatch.ts#L76-L114) — sends `acknowledgedEnqueueIndex + 1` and reads the next assignment only after committing coverage.
7. ServiceVersionRepo acknowledges the invocation and its enqueue cursor after both commit.
   - [`enqueueInvocation`](../../../packages/system-worker/src/externalOperations/invocationRunner.ts#L280-L294) — arms recovery before committing the assignment and returning coverage.
8. The ServiceVersionRepo alarm claims each non-live invocation. A saved `externalOutcome` or submission skips the provider request.
   - [`makeInvocationRunner`](../../../packages/system-worker/src/externalOperations/invocationRunner.ts#L270-L278) — starts independent background work for each pending `enqueueIndex` without a live request.
   - [`requestInvocation`](../../../packages/system-worker/src/externalOperations/invocationRunner.ts#L109-L130) — selects the exact external declaration and provides its release Layer and pinned read capability.
9. Record the external outcome. Recovery uses this observation if execution stops before mapping.
   - [`run`](../../../packages/system-worker/src/externalOperations/invocationRunner.ts#L184-L199) — persists the response or request failure and marks the row observed.
10. Select the registered branch and store the complete ordinary System command and any payload failure.
    - [`run`](../../../packages/system-worker/src/externalOperations/invocationRunner.ts#L200-L230) — maps the saved observation, binds the parent position and persists the exact submission.
11. ServiceVersionRepo calls `admitExternalContinuation` with the stored submission.
    - [`run`](../../../packages/system-worker/src/externalOperations/invocationRunner.ts#L233-L263) — sends the saved command and retains a verified content conflict for this ID.
12. ServiceChain arms its alarm before committing the admitted child and deleting its pending external operation together.
    - [`admitExternalContinuation`](../../../packages/system-worker/src/ServiceChain/admitExternalContinuation.ts#L141-L144) — runs the admission transaction under `commitWithRecovery` after remote validation.
13. ServiceVersionRepo deletes the stored submission after validating the returned `serviceIndex` exceeds `parentServiceIndex`. An invalid acknowledgement leaves the submission available for redelivery.
    - [`ServiceChain.admitExternalContinuation`](../../../packages/system-worker/src/ServiceChain/admitExternalContinuation.ts#L141-L217) — returns the admitted index, recovers an exact duplicate from local or published history and rejects different content.

14. The ServiceChain alarm starts eligible original delivery. The outbox resolves the continuation’s emitting release.
    - [`ServiceChain.ts:438-458`](../../../packages/system-worker/src/ServiceChain/ServiceChain.ts#L438-L458) — uses the same private lookup for the continuation’s admitted `serviceVersion`.
15. Deliver the ordinary continuation for original execution.
    - [`executeServiceOccurrence.ts:45-67`](../../../packages/owner-release-worker/src/ServiceVersionRepo/utils/executeServiceOccurrence.ts#L45-L67) — returns a construction failure before invocation lookup when the payload is SQL `NULL`.
16. Return the evaluated continuation with its own outcome and operations.
    - [`makeEvaluatedServiceCommand.ts:20-42`](../../../packages/owner-release-worker/src/ServiceVersionRepo/utils/makeEvaluatedServiceCommand.ts#L20-L42) — preserves admitted input and adds the release-local outcome and disposition hash.
17. Retain the continuation's original outcome in ServiceChain.
    - [`ServiceChain.ts:425-437`](../../../packages/system-worker/src/ServiceChain/ServiceChain.ts#L425-L437) — records each execution reply through `recordOriginalCommandOutcomeTx`.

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

ServiceVersionRepo acquires the release Layer and then arms its Repo alarm before
committing publication with the resource changes. The original RPC can return
before publication. The alarm starts delivery, and ServiceVersionRepo deletes
pending rows after ServiceVersionChain acknowledges them. ServiceVersionChain
compares full immutable retries using local rows or Archives; equal hashes alone cannot establish equal output. Its local commit acknowledges publication without waiting for archival. Archive delivery has one independent cursor; only its durable acknowledgement permits physical relocation of the covered local rows. Slow or new projection subscribers still read the complete logical history. [Version Chain Archives](./VersionChainArchives.md) owns those storage and recovery boundaries.
ServiceChain retains the original `outcome` with the admitted command.
An exact repeated original outcome returns before pending insertion and therefore
cannot recreate settled requests.

- [`materializeCommandTx.ts:63-78`](../../../packages/owner-release-worker/src/ServiceVersionRepo/materializeCommandTx.ts#L63-L78) — wraps the transaction in the scheduling permit and keeps Layer acquisition outside it.
- [`ServiceVersionRepo.ts:217-233`](../../../packages/owner-release-worker/src/ServiceVersionRepo/ServiceVersionRepo.ts#L217-L233) — delivers full pending evaluations to the same-key `appendEvaluatedCommands` RPC.
- [`ServiceVersionRepo.ts:239-260`](../../../packages/owner-release-worker/src/ServiceVersionRepo/ServiceVersionRepo.ts#L239-L260) — supplies `commitWithRecovery` to original execution and uses bounded replay for earlier positions.
- [`ServiceVersionChain.ts:697-724`](../../../packages/system-worker/src/ServiceVersionChain/ServiceVersionChain.ts#L697-L724) — compares full retained evaluated output at old positions before inserting the new suffix.
- [`makeOutboxDelivery.ts:288-296`](../../../packages/core/src/outbox/makeOutboxDelivery.ts#L288-L296) — decodes a successful receiver envelope before invoking local acknowledgement.
- [`makeOutboxQueue.ts:214-236`](../../../packages/system-worker/src/makeOutboxQueue/makeOutboxQueue.ts#L214-L236) — deletes exactly the acknowledged publication page in one synchronous transaction.
- [`recordOriginalCommandOutcomeTx.ts:49-64`](../../../packages/system-worker/src/ServiceChain/recordOriginalCommandOutcomeTx.ts#L49-L64) — compares complete admitted input and exact retained outcome before any repeated work insertion.

## Service history compaction

ServiceChain deletes finalized command rows once listed releases cover the prefix, a ServiceVersionChain has acknowledged publication through it and any pending branch floors permit compaction. On a predecessor's final branch page, `ServiceVersionRepo.readPage` waits for the publication outbox through `checkpoint.caughtUpThrough`. This lets the new ServiceVersionChain verify the inherited history. Projection enrollment can read resources without a branch floor.

- [`ServiceVersionRepo.readPage`](../../../packages/owner-release-worker/src/ServiceVersionRepo/ServiceVersionRepo.ts#L377-L404) — a branch read with a minimum index waits for publication of the final checkpoint after the resource read transaction.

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
name and version, parent `id`, `operationIndex`, parent `serviceIndex` and next
`enqueueIndex`. If an enqueue reply is lost, ServiceChain retries the same
assignment after a one-second cooldown for that release. The continuation can
arrive first. Its admission consumes the matching `pendingExternalOperations`
row while the assignment remains in `externalOperationOutbox` until the enqueue
acknowledgement commits. The pinned ServiceVersionRepo retains its invocation
until ServiceChain acknowledges the exact stored submission.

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

ServiceVersionChain delivers complete retained evaluations directly to exact Actor and Agent projection Repos. Their transaction applies only model output at the retained parent time and commits resources, checkpoint and complete selected publication atomically. Source acknowledgement may lag that commit after reply loss; it deletes no history. [SelectedViews](./SelectedViews.md) owns selected publication, captured snapshots, private Actor progress and selected history for backend Agents. [DeliveryAndRecovery](./DeliveryAndRecovery.md) owns independent subscriber retry and catch-up/enrollment ordering.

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

- [`ServiceVersionChain.ts:697-724`](../../../packages/system-worker/src/ServiceVersionChain/ServiceVersionChain.ts#L697-L724) — compares the complete retained command at each old publication position through local or archived history.
- [`appendEvaluatedCommandsTx.ts:74-195`](../../../packages/system-worker/src/ServiceVersionChain/appendEvaluatedCommandsTx.ts#L74-L195) — validates operation output and the contiguous release-local hash before synchronous history insertion.

[SelectedViews](./SelectedViews.md) contains Service Actor versus Agent materialization, captured snapshots, private-prefix and connection recovery. [DeliveryAndRecovery](./DeliveryAndRecovery.md) contains original-only outgoing work, independent requests and fanout acknowledgements. [RepoLifecycle](./RepoLifecycle.md) contains activation, fixed-prefix catch-up and schema gating. Dated results remain in [Plan 214](../../archive/plans/214-plan-service-ordered-operations-and-finalized-at.md) and the [pre-consolidation ServiceVersionRepo report](https://github.com/morgs32/zerospin/blob/79c1824b1a0353f770211851c0bfe1cc54d0ba46/packages/system-worker/src/ServiceVersionRepo/README.md); no current runtime acceptance is inferred from this source review.

## Service contract extensions

`ServiceVersionRepo.executeServiceOccurrence` applies shared model operations before evaluating the Service release’s extension in the same savepoint and evaluation clock. The extension reads the updated Service models. Its recorded operations follow the shared batch in authored order. A declared failure rolls back both batches before the failure outcome is retained. Original execution prepares outgoing commands and external work. During replay, the originating release reports whether it declared an extension for the command. Only then may the replaying release run its own extension and apply its model operations. Restoration applies retained model operations directly.
