---
title: Delivery and recovery
updated: 2026-12-18
sources:
  - path: packages/system-worker/src/AggregateChain/admitRecordedAggregateCommand.ts
    sha: 36eae59f67c0c00becd5e8049c546df5ae689bfc
    lines: 34-96
  - path: packages/system-worker/src/ServiceChain/admitRecordedServiceCommand.ts
    sha: 3391544c3a8588a4dbdcaa125dd0be48a07cd5e8
    lines: 29-89
  - path: packages/system-worker/src/commandOperations/recordedCommandProducer.ts
    sha: bb53f98d8a8df4ee8681c9be7fcfbfa82eca0767
    lines: 62-85
  - path: packages/system-worker/src/makeDORepo/makeRepoAlarms.ts
    sha: 02831150289322ac0a7b654e44b9ceaa6251ffba
    lines: 76-123
  - path: packages/system-worker/src/makeRecoveryRegistry/makeDeliveryDrain.ts
    sha: f5126c13aa34ad387491536fa3e21c46455d9358
    lines: 33-106
  - path: packages/system-worker/src/AggregateChain/recordOriginalCommandOutcomeTx.ts
    sha: a5bd4310434d8ba386b3dac7eb0492a875ea6331
    lines: 49-143
  - path: packages/system-worker/src/ServiceChain/recordOriginalCommandOutcomeTx.ts
    sha: c92ba794bd64ff6c0a24c0381d04a67994f0c08b
    lines: 49-140
  - path: packages/system-worker/src/makeRecoveryRegistry/makeDeliveryAttempts.ts
    sha: 9d2a9614fc677c805e5d0bd5b0ece0349cc7f3f9
    lines: 1-19
  - path: packages/system-worker/src/externalOperations/makeInvocationDispatch.ts
    sha: 32f1c77f13d5db6e547995f6ed85f0cc1b8add40
    lines: 1-116
  - path: packages/core/src/contracts/externalExecution/executeExternalRequest.ts
    sha: 6fbe146b858fa4254a5350ab1e01d8386502d45c
    lines: 14-52
  - path: packages/system-worker/src/ServiceChain/ServiceChain.ts
    sha: 8294fe3195807b032a756b1342d9d206e73ca14f
    lines: 213-275
  - path: packages/system-worker/src/ServiceChain/admitExternalContinuation.ts
    sha: b9b5fa778d4761f15275f8c62d807cbd9174c989
    lines: 1-218
  - path: packages/system-worker/src/AggregateChain/admitExternalContinuation.ts
    sha: f9c1b50db2eb5fc8da9625b38e983f6f9d508c7c
    lines: 1-216
  - path: packages/system-worker/src/AggregateVersionRepo/utils/prepareAggregateOutput.ts
    sha: 4986a2fe45bfba93406eeedf09c16d78d1cb1cde
    lines: 25-58
  - path: packages/owner-release-worker/src/ServiceVersionRepo/utils/prepareServiceOutput.ts
    sha: 58f49ba8cea5459b2bcb3fcf9b6009ee59341847
    lines: 25-54
  - path: packages/system-worker/src/AggregateChain/aggregateChainDbConfig.ts
    sha: 7cbad918dc1321d616d91dda96bc250dcdd39505
    lines: 67-80
  - path: packages/system-worker/src/ServiceChain/serviceChainDbConfig.ts
    sha: 81e323402d0296b3f9bccf48331d172969a6cc38
    lines: 64-77
  - path: packages/owner-release-worker/src/ServiceVersionRepo/utils/resolveServiceExecution.ts
    sha: 981ab9899b5a32a19e3cf9a131f9bf2631976134
    lines: 1-173
  - path: packages/shapes/src/utils/syncCodec.ts
    sha: 0638aba303a49f5db57ab3df83e81800cf0cb3ba
    lines: 6-44
  - path: packages/system-worker/src/commandOperations/makeCommandDeliveryQueue.ts
    sha: e83c9ec620b51f717511e3cc6a296810bb41ae74
    lines: 42-84
  - path: packages/system-worker/src/AggregateChain/AggregateChain.ts
    sha: f4dd35cb0634e6a36bd8df00009983d1dfae25f0
    lines: 260-298
  - path: packages/system-worker/src/makeFanoutQueue/makeFanoutQueue.ts
    sha: bbd44d38eccfd339a014f46b01c729e58e6a425f
    lines: 123-544
  - path: packages/system-worker/src/makeFanoutSubscriber/runFanoutCatchup.ts
    sha: aa3398467f5bf1a6f910bd3c3cfabf6887d8f93d
    lines: 34-96
  - path: packages/system-worker/src/makeFanoutSubscriber/subscribe.ts
    sha: 804a1318c95257b8c8a840f03c7ffd4e7b0086c8
    lines: 32-56
  - path: packages/system-worker/src/AggregateActorVersionRepo/AggregateActorVersionRepo.ts
    sha: 22359e4f81d4fbf6485c0f0587f9854f8d657c6c
    lines: 71-138
  - path: packages/system-worker/src/makeFanoutSubscriber/makeFanoutSubscriber.ts
    sha: d19ec2ab37ace6a5cbe0a7490e77cb604098f3a3
    lines: 185-195
  - path: packages/system-worker/src/makeFanoutQueue/runFanoutDeliveries.ts
    sha: a4f29c6140a1508cca3f5b393f7931347a796307
    lines: 24-63
  - path: packages/system-worker/src/makeFanoutQueue/makeFanoutQueueStorage.ts
    sha: d59f5fbb2c05ce48ffd425d6d7c9bc4bea97fc2b
    lines: 133-177
  - path: packages/system-worker/src/makeRecoveryRegistry/makeRecoveryRegistry.ts
    sha: 398f8f3e1a22340da7537f06c303a9324e2ada4f
    lines: 13-77
  - path: packages/system-worker/src/makeOutboxQueue/makeOutboxQueue.ts
    sha: d9813277f3d30ed60df15856866f001b2a1da5be
    lines: 265-305
  - path: packages/system-worker/src/externalOperations/resolveWorkContract.ts
    sha: 2677b8026ca8bf9f49d882421faebc445bedfbdf
    lines: 1-30
  - path: packages/core/src/contracts/prepareCommandOperation.ts
    sha: fe0614ffb4d85bee6f5e18800d0410bb7605596c
    lines: 1-118
  - path: packages/system-worker/src/AggregateActorVersionChain/AggregateActorHistory.ts
    sha: c38d5e7f577119c52497f2b2a0a20b746281aafe
    lines: 1-669
  - path: packages/system-worker/src/ServiceActorVersionChain/ServiceActorHistory.ts
    sha: 4b3db2375ea290dac022a8c1f56de3b5a4df822d
    lines: 1-688
  - path: packages/system-worker/src/externalOperations/invocationDbConfig.ts
    sha: 497d3ae648cbdd63c113aeffedcc5822327cb42a
    lines: 1-58
  - path: packages/system-worker/src/externalOperations/invocationRunner.ts
    sha: 417409dc994c138e56ee6fe2bcc70a2e871995f3
    lines: 1-377
---

# Delivery and recovery

Admission Chains retain original outcomes and pending outgoing work; VersionChains and selected Chains retain immutable history. A pending-delivery acknowledgement deletes that delivery row. A retained-history acknowledgement advances the subscriber cursor and preserves history. Resource owners retain checkpoints and complete pending delivery, without a second retained command journal.

## Trigger

1. AggregateChain or ServiceChain arms its Repo alarm before committing the original `outcome` and frozen outgoing work together.
   - [`recordOriginalCommandOutcomeTx.ts:49-143`](../../../packages/system-worker/src/AggregateChain/recordOriginalCommandOutcomeTx.ts#L49-L143) — compares original input/outcome, requires finalized predecessor order and atomically retains complete command/external delivery.
   - [`recordOriginalCommandOutcomeTx.ts:49-140`](../../../packages/system-worker/src/ServiceChain/recordOriginalCommandOutcomeTx.ts#L49-L140) — owns the separate Service original-outcome/pending-work transaction.

```mermaid
sequenceDiagram
  participant Chain as AggregateChain or ServiceChain
  participant Repo as Pinned AggregateVersionRepo or ServiceVersionRepo
  participant Provider as Authored provider request
  Chain->>Repo: repo.enqueueInvocation(...)
  Repo-->>Chain: acknowledgedEnqueueIndex
  Note over Chain,Repo: The invocation may run before this reply reaches the Chain
  Repo->>Provider: external.request(...)
  Provider-->>Repo: response or failure
  Repo->>Repo: buildExternalContinuation(...)
  Repo->>Chain: chain.admitExternalContinuation(...)
  Chain-->>Repo: aggregateIndex or serviceIndex
```

## Annotated workflow steps

1. The originating Chain’s alarm starts delivery independently for each pinned release. After a failed enqueue, only that release waits one second before retry.
   - [`makeDeliveryAttempts`](../../../packages/system-worker/src/makeRecoveryRegistry/makeDeliveryAttempts.ts#L5-L18) — a live claim excludes another attempt for the same release and a failed attempt leaves an in-memory retry time.
   - [`deliver`](../../../packages/system-worker/src/externalOperations/makeInvocationDispatch.ts#L76-L114) — sends `acknowledgedEnqueueIndex + 1` and reads the next assignment only after committing coverage.
2. The pinned VersionRepo acknowledges durable enqueue. A lost reply leaves the assignment in the originating Chain’s outbox.
   - [`enqueueInvocationTx`](../../../packages/system-worker/src/externalOperations/invocationRunner.ts#L72-L107) — returns existing coverage for duplicates, rejects gaps and commits each new assignment with the cursor.
   - [`acknowledge`](../../../packages/system-worker/src/externalOperations/makeInvocationDispatch.ts#L47-L74) — validates the returned index and advances the Chain cursor in the transaction that deletes covered `externalOperationOutbox` rows.
   - [`enqueueInvocation`](../../../packages/system-worker/src/externalOperations/invocationRunner.ts#L288-L302) — arms recovery before committing the assignment and returning coverage.
3. The pinned VersionRepo alarm claims each non-live invocation. A saved `externalOutcome` or submission skips the provider request.
   - [`makeInvocationRunner`](../../../packages/system-worker/src/externalOperations/invocationRunner.ts#L274-L286) — starts independent background work for each pending `enqueueIndex` without a live request.
   - [`requestInvocation`](../../../packages/system-worker/src/externalOperations/invocationRunner.ts#L109-L130) — selects the exact external declaration and provides its release Layer and pinned read capability.
4. `executeExternalRequest` returns the encoded response or request failure with its observation time. An interrupted request leaves recovery pending. The pinned VersionRepo writes the returned outcome before mapping.
   - [`executeExternalRequest`](../../../packages/core/src/contracts/externalExecution/executeExternalRequest.ts#L23-L52) — encodes a usable response, propagates interruption and constructs the observed success or failure.
   - [`run`](../../../packages/system-worker/src/externalOperations/invocationRunner.ts#L190-L207) — persists the response or request failure and marks the row observed.
5. Select the registered branch and store the complete ordinary System command and any payload failure.
   - [`run`](../../../packages/system-worker/src/externalOperations/invocationRunner.ts#L208-L240) — maps the saved observation, binds the parent position and persists the exact submission.
6. The pinned VersionRepo calls `admitExternalContinuation` with the stored submission.
   - [`run`](../../../packages/system-worker/src/externalOperations/invocationRunner.ts#L241-L273) — sends the saved submission and retains a verified content conflict for its parent command and operation index.
7. AggregateVersionRepo or ServiceVersionRepo validates the returned Chain index against the stored parent before deleting the submission. A malformed reply or a position at or before the parent leaves the exact submission available for recovery.
   - [`AggregateChain.admitExternalContinuation`](../../../packages/system-worker/src/AggregateChain/admitExternalContinuation.ts#L138-L215) — returns the admitted index, recovers an exact duplicate from local or published history and rejects different content.
   - [`ServiceChain.admitExternalContinuation`](../../../packages/system-worker/src/ServiceChain/admitExternalContinuation.ts#L141-L217) — returns the admitted index, recovers an exact duplicate from local or published history and rejects different content.

Original delivery evaluates the admitted continuation using its ordinary contract. A mapper or encoding failure retains a null payload and its original `payloadFailure`. Evaluation records that failure with zero operations.

## Frozen work, observations and uncertainty

Only original execution freezes outgoing operations and their exact portable input. Parallel replay drops command and external descriptions before preparation; retained-output restoration republishes the identical complete evaluated command while applying model members only. VersionChain history retains sparse authored `operationIndex` and the complete parent command. Neither replay, history reads nor projection starts external requests.

- [`prepareAggregateOutput.ts:25-58`](../../../packages/system-worker/src/AggregateVersionRepo/utils/prepareAggregateOutput.ts#L25-L58) — filters outgoing descriptions during fresh replay and prepares frozen original output.
- [`prepareServiceOutput.ts:25-54`](../../../packages/owner-release-worker/src/ServiceVersionRepo/utils/prepareServiceOutput.ts#L25-L54) — preserves sparse model indexes while omitting replay command/external preparation.

Each Chain assignment records the parent command’s canonical `id`, `operationIndex`, pinned release, parent Chain position, `enqueueIndex`, exact external contract name/version and frozen payload. If continuation admission arrives first, `admitExternalContinuation` consumes the matching `pendingExternalOperations` row with child admission. The `externalOperationOutbox` row remains until the Chain commits the enqueue acknowledgement. Independent invocations can finish in any order.

- [Aggregate assignment storage](../../../packages/system-worker/src/AggregateChain/aggregateChainDbConfig.ts)
- [Service assignment storage](../../../packages/system-worker/src/ServiceChain/serviceChainDbConfig.ts)

The pinned VersionRepo owns provider progress. The authored Effect controls retry schedules and deadlines. Before an outcome is stored, recovery may repeat a write that already succeeded at the provider. Every attempt must use the same repeat-safe identity from the frozen payload. Once a submission is stored, the version repo resends it verbatim. The receiving Chain assigns the child its own canonical `id` and removes its pending external operation in one admission transaction. The child’s `externalOrigin` retains the parent’s canonical `id` and `operationIndex` through publication and compaction.

- [Invocation storage](../../../packages/system-worker/src/externalOperations/invocationDbConfig.ts)
- [Invocation recovery](../../../packages/system-worker/src/externalOperations/invocationRunner.ts)

## Ordinary command delivery

AggregateChain and ServiceChain freeze each command's address, release, contract
version and exact payload with the original `outcome`. The source dispatches
the oldest unresolved `(sourceIndex, operationIndex)` for each destination
Service or Aggregate instance. Releases of the same destination share this
order. Transport uncertainty or capacity delays only that destination for one
second. Other destinations can proceed.

The destination rechecks its checkpoint for that source inside the admission
transaction. A greater position can skip gaps and commits with the admitted
command and `destinationIndex`. An equal retry checks the exact input against
local or published history and recovers the original `id`, even at capacity.
A lower position is stale and receives no assignment. Missing history remains
retryable.

- [Recorded position](../../../packages/system-worker/src/commandOperations/recordedCommandProducer.ts#L62-L85) — compares the source position lexicographically.
- [Service admission](../../../packages/system-worker/src/ServiceChain/admitRecordedServiceCommand.ts#L29-L89) — commits the checkpoint and recovers exact retries through Service history.
- [Aggregate admission](../../../packages/system-worker/src/AggregateChain/admitRecordedAggregateCommand.ts#L34-L96) — checks the addressed Aggregate instance and looks up the admitted command after commit.

The source verifies the echoed position, awaits the addressed VersionRepo's
`awaitEvaluatedCommand` and compares the canonical `id`. It saves
`destinationOutcome` before dispatching the next command to that Chain.
Otherwise a lost reply could leave the only recoverable assignment overwritten.
The continuation proceeds independently for that source position, selecting
the branch by `outcome.result._tag`. Recovery reuses the saved `outcome` and
any `continuationFailure`. The source admits a child and deletes the pending
row atomically. An omitted branch consumes the row without a child.

An explicit terminal admission refusal produces a structured error log with the
source operation position, destination address and refusal code before
the source Chain consumes the row. Transport errors, lost replies and admission
capacity leave the row retryable.

- [Command delivery queue](../../../packages/system-worker/src/commandOperations/makeCommandDeliveryQueue.ts)
- [Command continuation builder](../../../packages/core/src/contracts/buildCommandContinuation.ts)

Original command preparation requires the destination release's exact claims-free ordinary `system` grant before allocating and freezing destination input. A claims-free Actor or Agent grant alone does not authorize this path.

- [`prepareCommandOperation.ts:27-40`](../../../packages/core/src/contracts/prepareCommandOperation.ts#L27-L40) — requires the exact registered owner definition and System-granted ordinary contract before preparation.

## Fanout catch-up and enrollment

`makeFanoutQueue` binds one typed owner `readPage`, structured subscriber identity columns, acknowledgement column, key conversions, exact owner key and required runtime/invocation/RPC-encoding policies. It does not discover history, merge journals or maintain a second payload copy. Queue RPCs validate safe nonnegative cursors before acquiring history or recovery; enrollment also validates the full source-qualified identity and rejects progress beyond the retained tip. Domain validation stays with the receiver. Zero denotes no acknowledged occurrence; the reported page tip is not an acknowledgement.

- [`makeFanoutQueue.ts:123-209`](../../../packages/system-worker/src/makeFanoutQueue/makeFanoutQueue.ts#L123-L209) — declares explicit source/history/subscriber bindings and injected execution policies.
- [`makeFanoutQueue.ts:464-544`](../../../packages/system-worker/src/makeFanoutQueue/makeFanoutQueue.ts#L464-L544) — decodes page/enrollment boundaries before source reads and retained membership changes.

Subscriber `catchup(index?)` fixes its inclusive boundary from the explicit index or first observed source tip, applies complete pages through the normal receiver and rereads durable progress. Later production cannot extend the pass. Subscriber `subscribe(index?)` completes catch-up, rereads committed progress and then invokes source enrollment. Source `queue.subscribe` atomically inserts/advances membership and schedules delivery; it returns after enrollment without waiting for recipients. Retained history covers commands appended between catch-up and enrollment. Failed catch-up never enrolls. Reconstruction resumes committed progress. VersionRepo activation uses `.catchup()` and keeps source-authored release enrollment; selected projections `.subscribe()` before readiness. Actor projections first drain existing pending publication through their captured materialization head so a full 64-position outbox cannot block its own catch-up recovery. No execution permit or SQL transaction spans remote delivery, catch-up or enrollment.

- [`runFanoutCatchup.ts:34-96`](../../../packages/system-worker/src/makeFanoutSubscriber/runFanoutCatchup.ts#L34-L96) — fixes the boundary, rereads committed cursor after in-flight requests and fails absent/nonadvancing history.
- [`subscribe.ts:32-57`](../../../packages/system-worker/src/makeFanoutSubscriber/subscribe.ts#L32-L57) — enrolls only after successful catch-up and disposes the source capability.

Enrollment proceeds independently of any live drain because a drain can await a cold receiver's subscriber accessor while that receiver's activation is subscribing back to the same source. The source can commit enrollment while that drain waits.

```mermaid
sequenceDiagram
  participant makeFanoutQueue
  participant AggregateActorVersionRepo
  participant makeFanoutSubscriber
  makeFanoutQueue->>AggregateActorVersionRepo: repo.actorVersionChainFanoutSubscriber(...)
  AggregateActorVersionRepo->>makeFanoutSubscriber: subscriber.subscribe()
  makeFanoutSubscriber->>makeFanoutQueue: queue.getPage(...)
  makeFanoutQueue-->>makeFanoutSubscriber: retained suffix through captured tip
  makeFanoutSubscriber->>makeFanoutQueue: queue.subscribe(...)
  makeFanoutQueue-->>makeFanoutSubscriber: durable enrollment with recovery armed
  makeFanoutSubscriber-->>AggregateActorVersionRepo: activation subscription complete
  AggregateActorVersionRepo-->>makeFanoutQueue: source-bound subscriber capability
```

## Annotated workflow steps

1. The live queue drain acquires the exact receiving accessor; the cold receiver must finish activation before replying.
   - [`makeFanoutQueue.ts:210-243`](../../../packages/system-worker/src/makeFanoutQueue/makeFanoutQueue.ts#L210-L243) — resolves the exact Repo, acquires the accessor and waits for receiver commitment before advancing acknowledgement.
2. A ready Actor projection drains pending publication through its captured head before catching up. Initial enrollment runs from the Repo alarm.
   - [`AggregateActorVersionRepo.ts:126-138`](../../../packages/system-worker/src/AggregateActorVersionRepo/AggregateActorVersionRepo.ts#L126-L138) — waits for previously committed publication before requesting the current suffix.
3. Catch-up requests retained history without owning a source drain permit.
   - [`runFanoutCatchup.ts:44-57`](../../../packages/system-worker/src/makeFanoutSubscriber/runFanoutCatchup.ts#L44-L57) — issues bounded `getPage` from the durable local cursor.
4. The page carries complete rows and whole retained tip; the first tip fixes catch-up's boundary.
   - [`runFanoutCatchup.ts:58-77`](../../../packages/system-worker/src/makeFanoutSubscriber/runFanoutCatchup.ts#L58-L77) — validates the tip and requires history if the current cursor has not reached that boundary.
5. After catch-up commits, enroll its reread durable cursor.
   - [`subscribe.ts:38-55`](../../../packages/system-worker/src/makeFanoutSubscriber/subscribe.ts#L38-L55) — reads the committed cursor and calls source `subscribe` with exact key fields.
6. The source validates the tip and subscriber identity, arms its alarm and commits membership independently of delivery.
   - [FanoutQueue.subscribe](../../../packages/system-worker/src/makeFanoutQueue/makeFanoutQueue.ts#L503-L544) — rejects progress past the tip before protecting the local upsert.
7. Successful subscription lets receiver activation finish.
   - [`makeFanoutSubscriber.ts:185-210`](../../../packages/system-worker/src/makeFanoutSubscriber/makeFanoutSubscriber.ts#L185-L210) — awaits `subscribeFanout` through its RPC encoder.
8. The original drain may now obtain the capability and deliver its immutable page, even if catch-up already committed it.
   - [`makeFanoutQueue.ts:233-243`](../../../packages/system-worker/src/makeFanoutQueue/makeFanoutQueue.ts#L233-L243) — waits for the capability and advances source acknowledgement only after successful receipt.

## Independent failures and durable recovery

Each fanout pass captures one finite source tip. Every subscriber receives its own immutable suffix through that boundary. SQL excludes in-flight/failed structured identities before the bounded concurrency limit. One recipient's typed failure or defect leaves its source cursor unchanged and does not cancel healthy recipients; it is excluded only for that drain. Missing history fails the attempt and retains recovery. Monotonic acknowledgement/enrollment cannot rewind a newer committed cursor. A receiver commit followed by reply loss may redeliver identical history; resource owners recognize committed positions. No persisted suspension/manual resume state is needed.

- [`runFanoutDeliveries.ts:24-63`](../../../packages/system-worker/src/makeFanoutQueue/runFanoutDeliveries.ts#L24-L63) — fixes one boundary, tracks independent recipients and combines Causes after each completes.
- [`makeFanoutQueueStorage.ts:151-211`](../../../packages/system-worker/src/makeFanoutQueue/makeFanoutQueueStorage.ts#L151-L211) — performs monotonic acknowledgement/enrollment and bounded structured identity selection.

Each Repo has one physical alarm. Finish remote validation first. Under the
append ordering permit, `commitWithRecovery` takes the scheduling permit,
awaits `storage.setAlarm(Date.now())` and runs the synchronous SQL transaction.
An arm failure prevents the write. Rollback can leave one empty alarm.
The original acknowledgement uses the same guard around
`recordOriginalCommandOutcomeTx`, committing the original `outcome`, finalized
position and emitted work together. AggregateChain releases its finalization
waiters after that commit.

- [RepoAlarms.commitWithRecovery](../../../packages/system-worker/src/makeDORepo/makeRepoAlarms.ts#L76-L81) — serializes the arm and transaction against idle alarm retirement.
- [Outbox acknowledgement](../../../packages/system-worker/src/makeOutboxQueue/makeOutboxQueue.ts#L265-L282) — protects the Chain's acknowledgement transaction before notifying callers.

On each pass `RepoAlarms.run` protects the next alarm before discovery. It
rereads local cursors, pending rows and Agent deadlines under the scheduling
permit. A live or cooling queue still needs recovery. Only the alarm can retire
itself after finding no remaining work. Outside the permit each eligible drain
runs independently under `ctx.waitUntil`. A slow Actor leaves Archive and Agent
delivery free to advance. A successful drain checks for newer work immediately.
Durable Object outboxes make one transport attempt. A failed queue pauses for
one second. Eviction can discard those in-memory deadlines.

- [RepoAlarms.run](../../../packages/system-worker/src/makeDORepo/makeRepoAlarms.ts#L91-L123) — protects discovery and dispatches ready work outside the scheduling permit.
- [Recovery registry](../../../packages/system-worker/src/makeRecoveryRegistry/makeRecoveryRegistry.ts#L13-L52) — reads current obligations and skips live or cooling operations.

Explicit startup, execution, replay and capacity relief can call
`drain(throughIndex)` while an alarm cannot enter. A caller joins or starts the
queue and returns as soon as committed progress covers the requested prefix.
A failure reaches uncovered callers immediately, even with another recipient
in flight. During cooldown new callers check coverage first, then receive the
saved failure. Cancelling a wait leaves the Repo's delivery running.

- [Delivery drain](../../../packages/system-worker/src/makeRecoveryRegistry/makeDeliveryDrain.ts#L33-L106) — releases prefix waiters and retains the first failure until retry.

## Historical evidence

[Plan 213](../../archive/plans/213-plan-aggregate-external-operation-outbox.md), [219](../../archive/plans/219-plan-service-external-operation-outbox.md) and [196](../../archive/plans/196-plan-service-chain-original-operations-and-external-work.md) retain dated request/settlement/continuation evidence. [Plans 215](../../archive/plans/215-plan-service-commands-backed-actor-fanout.md) and [216](../../archive/plans/216-plan-service-actor-subscriber-identity.md) retain real queue/projection, fixed-tip, enrollment-gap, independent-recipient and lost-reply reconstruction evidence. Exact earlier counts and fixture boundaries remain in the [pre-consolidation external report](https://github.com/morgs32/zerospin/blob/79c1824b1a0353f770211851c0bfe1cc54d0ba46/packages/system-worker/src/externalOperations/README.md) and [fanout report](https://github.com/morgs32/zerospin/blob/79c1824b1a0353f770211851c0bfe1cc54d0ba46/packages/system-worker/src/makeFanoutQueue/README.md#verified-service-fanout-seam). Fixture providers, trusted source paths and explicit activation/native-alarm controls do not prove provider networking, authenticated browser behavior, production redeployment acceptance or deployed timing. This migration executes none of those runtime scenarios.

## Actor Archive delivery

Actor Chains have one logical Archive subscriber across every physical range.
Their source-owned directory routes rollover; allocating a successor does not
advance archival acknowledgement. The queue's existing synchronous acknowledgement
callback advances its cursor and removes covered local resolution children and
public parents in the same transaction. The Node protocol and private completion
retention are independent of that physical relocation.

- [`AggregateActorHistory.ts:296-356`](../../../packages/system-worker/src/AggregateActorVersionChain/AggregateActorHistory.ts#L296-L356) — routes complete Aggregate publication pages across physical ranges and records successors after definite capacity failure.
- [`ServiceActorHistory.ts:262-324`](../../../packages/system-worker/src/ServiceActorVersionChain/ServiceActorHistory.ts#L262-L324) — finishes every offered Service publication portion before fanout acknowledgement.

The earlier AAVC/SAVC publication reply to AAVR/SAVR proves logical position coverage. It
does not compare retry bytes against an old Archive: the bound producer's durable
outbox owns publication immutability. Covered retries can settle without that
Archive, while physical Archive append still verifies complete public/private
equality. Both the Actor Repo's pending outbox and the Actor Chain's unarchived
suffix have independent 64-position bounds, so a blocked Archive cannot move an
unbounded pending publication backlog into the resource owner.

Actor receive orchestration recovers its specific pending-capacity refusal by
draining prior committed output through a captured materialization head and
retrying that same page once. The SQL refusal remains mutation-free. Draining
failure preserves the original capacity refusal; a second refusal is left to
ordinary source recovery. This also prevents healthy multi-page constructor
catch-up from failing just because the first page's background publisher has not
finished yet. Successful first-attempt pages do not await their own publication.

- [`AggregateActorHistory.ts:589-661`](../../../packages/system-worker/src/AggregateActorVersionChain/AggregateActorHistory.ts#L589-L661) — derives publication coverage from the current local head and inserts only the new suffix.
- [`ServiceActorHistory.ts:449-490`](../../../packages/system-worker/src/ServiceActorVersionChain/ServiceActorHistory.ts#L449-L490) — preserves the same Service publication coverage contract.
