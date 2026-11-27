---
title: Canonical History Handoff
updated: 2026-11-27
sources:
  - path: packages/owner-release-worker/src/ServiceVersionRepo/replayCommands/replayCommand.ts
    sha: f316f968dc6f5541684dce8c8cbf1507620e3433
    lines: 1-177
  - path: packages/system-worker/src/ServiceChain/onRepoStartup/onRepoStartup.ts
    sha: 1b3fc7afe2353e6b79bb40f0eb45e7d701ac4314
    lines: 1-63
  - path: packages/system-worker/src/ServiceChain/getPublishedServiceHistory.ts
    sha: 917e34116ca388e33de2246362dc949bbcb10880
    lines: 1-31
  - path: packages/system-worker/src/ServiceChain/compactServiceHistory.ts
    sha: 69976143d515f7ba796723066a45ab988d0dc885
    lines: 1-48
  - path: packages/core/src/system/make/makeSystem/validateReleaseRegistries.ts
    sha: 3d39e8d294ba27a905cf029a18db3ea003df7057
    lines: 1-101
  - path: packages/system-worker/src/AggregateChain/AggregateChain.ts
    sha: e3be6a3db18883b650dbfa98b6f5dd8ac3397e79
    lines: 1-1021
  - path: packages/system-worker/src/ServiceChain/ServiceChain.ts
    sha: ceab16e7e444aabd641c230377c698950b606b90
    lines: 1-889
  - path: packages/system-worker/src/makeFanoutQueue/makeFanoutQueue.ts
    sha: 8d3fdd39975c954bf3348e5859e16c31c175e9aa
    lines: 1-507
  - path: packages/owner-release-worker/src/ServiceVersionRepo/ServiceVersionRepo.ts
    sha: 85ce210a1080d9f36e058f4e789eff176f7368cf
    lines: 1-356
  - path: packages/system-worker/src/makeFanoutSubscriber/makeFanoutSubscriber.ts
    sha: da73e81eede9e189506c48ea6ad3d0a313254d25
    lines: 1-213
  - path: packages/system-worker/src/ServiceVersionChain/ServiceVersionChain.ts
    sha: 7d0830608c43d10ae3c0f558104d88b20b5f1a74
    lines: 1-726
  - path: packages/system-worker/src/makeFanoutQueue/makeFanoutQueueStorage.ts
    sha: 10dbb9657ace5e9f2a0590ddcadff203ea4cbd7c
    lines: 1-238
  - path: packages/system-worker/src/AggregateChain/compactAggregateHistory.ts
    sha: 9d203ded826484272ba110e074fc096b760866e6
    lines: 1-55
  - path: packages/owner-release-worker/src/AggregateVersionRepo/AggregateVersionRepo.ts
    sha: 352bbfda0262d653d2d326bcdc4f25381c699a3c
    lines: 1-491
  - path: packages/system-worker/src/ServiceChain/readServiceCommand.ts
    sha: 414a07edf9cdd2ebe81dd10eb3f11c2216de67a6
    lines: 1-60
  - path: packages/system-worker/src/AggregateChain/readAggregateCommand.ts
    sha: c2a8585536d2bffc02f68ae59e08513c29150359
    lines: 1-59
  - path: packages/system-worker/src/executeDirectSystemAggregateCommand/executeDirectSystemAggregateCommand.ts
    sha: 06ec51b7e51828f690de26526c96c261921e5fe2
    lines: 1-51
  - path: packages/system-worker/src/executeDirectServiceCommand/executeDirectServiceCommand.ts
    sha: 74293521842cec50537072d64460bd2873922b9b
    lines: 1-46
  - path: packages/system-worker/src/AggregateChain/admitAggregateCommands/appendAggregateCommand.ts
    sha: 885ac75cc0a513f0e5acc9d11d20877931a48c89
    lines: 1-57
  - path: packages/system-worker/src/ServiceChain/admitServiceCommands/appendServiceCommand.ts
    sha: 2ee0be17ec5872cf9643b733b4a54d3cc45f9dc2
    lines: 1-53
  - path: packages/browser/src/Node/isNodeAdmissionBackpressure.ts
    sha: 7f9e5ed77c9ffa4aeb8dd90bc033451bc4a76cd1
    lines: 1-12
  - path: packages/browser/src/AggregateNode/AggregateNodeSynchronization.ts
    sha: 90f464dc4bf09f2c290235d9db000add060d73af
    lines: 1-1007
  - path: packages/browser/src/ServiceNode/ServiceNodeSynchronization.ts
    sha: beba3bb1b45d7566606976797e527eaf2d94a639
    lines: 1-875
  - path: packages/system-worker/src/ServiceChain/admitRecordedServiceCommandTx.ts
    sha: 2083712b9e9b350fa6f7c130dcbcf448d5749f29
    lines: 1-204
  - path: packages/system-worker/src/AggregateChain/admitRecordedAggregateCommandTx.ts
    sha: b143c81f2613899e45c7804cba3df8596c185d91
    lines: 1-161
  - path: packages/agent-worker/src/runtime/allocateAgentProducerIndex.ts
    sha: e32393c9e11936b6f95f71505247645f01919106
    lines: 1-21
  - path: packages/system-worker/src/ServiceChain/admitServiceAgentCommandTx.ts
    sha: a98b708255828e1eb8eb3f64da9d5087211186ac
    lines: 1-90
  - path: packages/system-worker/src/AggregateChain/admitAggregateAgentCommandTx.ts
    sha: f7798156bcf81725c1135837da62227b6bf6592a
    lines: 1-73
  - path: packages/system-worker/src/ServiceChain/recordExternalOutcomeAndAdmitCommandTx.ts
    sha: edd74e04976e1610194dee3876ba94a6452e633e
    lines: 1-96
  - path: packages/system-worker/src/AggregateChain/recordExternalOutcomeAndAdmitCommandTx.ts
    sha: 6dc23661f778826b2abe87275f49f86acccadaf8
    lines: 1-97
  - path: packages/owner-release-worker/src/AggregateVersionRepo/authorizeAggregateSession/authorizeAggregateSession.ts
    sha: 6ea4d758390e5208fb276cd0aaba0141a025387a
    lines: 1-214
  - path: packages/system-worker/src/SystemRepo/systemRepoDbConfig.ts
    sha: 4fee50b7aa46276217d460cecd846fa23dfa7caa
    lines: 1-60
  - path: packages/system-worker/src/AggregateChain/onRepoStartup/onRepoStartup.ts
    sha: 5e4b8456f692d5628e31643873127e16edbd1f8f
    lines: 1-68
  - path: packages/owner-release-worker/src/AggregateVersionRepo/initializeAggregatePredecessor.ts
    sha: a859ea571834157d5bd70f5ca24e7883fc6fa2cf
    lines: 1-103
---

`AggregateChain` and `ServiceChain` retain their local admitted-command suffixes.
Aggregate release enrollment fixes the predecessor prefix and the start of ongoing
replay. Service release enrollment records the same boundary. ServiceChain compacts finalized commands after release coverage and publication are durable.

## Trigger

1. `makeSystem` validates Aggregate and Service predecessors.
   - [`validateReleaseRegistries.ts:21-74`](../../../packages/core/src/system/make/makeSystem/validateReleaseRegistries.ts#L21-L74) — requires a registered earlier predecessor for each child release of either owner.
2. `AggregateChain` enrolls newly listed releases when it activates for the deployment.
   - [`onRepoStartup.ts:18-56`](../../../packages/system-worker/src/AggregateChain/onRepoStartup/onRepoStartup.ts#L18-L56) — captures the admitted position and inserts new replay subscribers in one transaction.
3. `ServiceChain` enrolls each listed Service release.
   - [`onRepoStartup.ts:15-42`](../../../packages/system-worker/src/ServiceChain/onRepoStartup/onRepoStartup.ts#L15-L42) — saves the current admitted position for each new release with a predecessor.

## Aggregate predecessor and replay

```mermaid
sequenceDiagram
  participant AggregateChain
  participant AggregateVersionRepo
  participant Predecessor as Predecessor AggregateVersionChain
  participant Fanout as replayCommandsFanout
  AggregateVersionRepo->>AggregateChain: source.prepareAggregatePredecessor(...)
  AggregateChain-->>AggregateVersionRepo: named predecessor version and saved watermark
  AggregateVersionRepo->>AggregateChain: source.catchupAggregatePredecessor(...)
  alt branchFrom
    AggregateVersionRepo->>AggregateChain: readAggregateBranchPage(...)
    AggregateVersionRepo->>AggregateVersionRepo: commit resource page and cursor
    AggregateVersionRepo->>Predecessor: verify published checkpoint via child AggregateVersionChain
    AggregateVersionRepo->>AggregateChain: acknowledgeAggregateBranch(...)
  else rebuildFrom
    AggregateVersionRepo->>Predecessor: history.getEvaluatedCommandPage(...)
    AggregateVersionRepo->>AggregateVersionRepo: replayCommands(...)
  end
  Fanout->>AggregateVersionRepo: repo.replayCommandsFanoutSubscriber(...)
  AggregateVersionRepo-->>Fanout: suffix replay and publication acknowledgement
  Fanout->>Fanout: storage.acknowledge(...)
```

## Annotated workflow steps

1. `AggregateChain.onRepoStartup` records the predecessor and the instance's admitted position in each new release's replay subscriber row. For a nonzero branch, original execution stops at that index. Admission can continue up to its normal backlog limit. The recovery alarm opens the pending child even when it has no session. [Enrollment](../../../packages/system-worker/src/AggregateChain/onRepoStartup/onRepoStartup.ts) · [Original delivery](../../../packages/system-worker/src/AggregateChain/readDeliverableAggregateCommand.ts)
2. `AggregateVersionRepo` reads the saved watermark and asks `AggregateChain.catchupAggregatePredecessor` to finish original execution and predecessor publication through it. Genesis needs no predecessor resources and can be installed on first access. [Predecessor initialization](../../../packages/owner-release-worker/src/AggregateVersionRepo/initializeAggregatePredecessor.ts)
3. For `branchFrom`, the child calls `readAggregateBranchPage`. The predecessor seeks past the cursor on its change index and loads each represented model in a batch. The child stages each page with its cursor, then installs the model rows and materialization head in the final transaction. [Resource paging](../../../packages/system-worker/src/resourceBranch/readResourceChangePage.ts) · [Transactional import](../../../packages/system-worker/src/resourceBranch/importBranchPage.ts)
4. `AggregateVersionChain.initializeBranchHistory` verifies the predecessor's published hash and commits its inherited prefix and first local archive position. The child then calls `acknowledgeAggregateBranch` to release original delivery. A retry preserves any later subscriber progress. [History adoption](../../../packages/system-worker/src/AggregateVersionChain/initializeBranchHistory/initializeBranchHistory.ts) · [Acknowledgement](../../../packages/system-worker/src/AggregateChain/acknowledgeAggregateBranch/acknowledgeAggregateBranch.ts)
5. For `rebuildFrom`, the child reads the predecessor's evaluated command pages through the saved watermark, runs `replayCommands` against its own models and publishes each page. Both release kinds receive subsequent finalized commands through `AggregateChain.replayCommandsFanout`. [Rebuild initialization](../../../packages/owner-release-worker/src/AggregateVersionRepo/initializeAggregatePredecessor.ts) · [Compaction](../../../packages/system-worker/src/AggregateChain/compactAggregateHistory.ts)

Aggregate and Service resource pages contain up to 64 rows and budget 1 MiB of UTF-8 JSON, including deletion markers, escaped resource values and the checkpoint. A single larger row travels alone so the importer can advance its cursor. The encoded staging row must fit the deployed Durable Object SQLite row limit, and the RPC value must fit the 32 MiB serialized message limit. [Cloudflare SQLite storage limits](https://developers.cloudflare.com/durable-objects/platform/limits/#sql-storage-limits) · [Workers RPC limitations](https://developers.cloudflare.com/workers/runtime-apis/rpc/#limitations)

## Service publication and compaction

```mermaid
sequenceDiagram
  participant ServiceChain
  participant ServiceVersionRepo
  participant ServiceVersionChain
  ServiceChain->>ServiceVersionRepo: replayCommandsFanoutSubscriber(...).receive(...)
  ServiceVersionRepo->>ServiceVersionChain: appendEvaluatedCommands(...)
  ServiceVersionChain-->>ServiceVersionRepo: Durable append acknowledgement
  ServiceVersionRepo-->>ServiceChain: Published through delivered serviceIndex
  ServiceChain->>ServiceChain: Advance replay acknowledgement and compact covered rows
```

## Annotated workflow steps

1. ServiceChain delivers finalized commands to the enrolled release.
   - [`makeFanoutQueue.ts:307-319`](../../../packages/system-worker/src/makeFanoutQueue/makeFanoutQueue.ts#L307-L319) — opens the release subscriber and calls its receive method.
2. ServiceVersionRepo drains its evaluated-command outbox through the delivered position.
   - [`ServiceVersionRepo.ts:147-160`](../../../packages/owner-release-worker/src/ServiceVersionRepo/ServiceVersionRepo.ts#L147-L160) — publishes complete evaluated commands with `appendEvaluatedCommands`.
3. ServiceVersionChain commits the evaluated commands and acknowledges the append.
   - [`ServiceVersionChain.ts:544-611`](../../../packages/system-worker/src/ServiceVersionChain/ServiceVersionChain.ts#L544-L611) — validates duplicates and stores fresh publications before Archive delivery.
4. ServiceVersionRepo returns the replay acknowledgement after publication. A pull during startup advances local materialization without advancing the ServiceChain acknowledgement.
   - [`ServiceVersionRepo.ts`](../../../packages/owner-release-worker/src/ServiceVersionRepo/ServiceVersionRepo.ts) — drains publication before returning from a pushed delivery, including a retry of materialized commands.
5. ServiceChain advances the acknowledgement and deletes the covered finalized prefix in one transaction. Every listed release must cover the prefix through its initialization boundary or acknowledgement, and at least one acknowledgement must prove publication through it.
   - [`compactServiceHistory.ts`](../../../packages/system-worker/src/ServiceChain/compactServiceHistory.ts) — computes the common boundary, records it and deletes local command rows through it.

### Service resource branch initialization

1. `ServiceChain` enrolls each `branchFrom` release and pins the admitted command suffix after the current compaction floor. Its replay fanout holds delivery to that release until initialization completes. The predecessor must have materialized through the floor before it serves the first page.
2. The predecessor's `ServiceVersionRepo` commits a change index keyed by model name and resource ID alongside resource mutations, its materialization head and its existing publication outbox. A deletion keeps the identity and last index. Recreation replaces the marker. A command with zero model operations still advances the head.
3. The child requests pages in `(lastIndex, modelName, resourceId)` order. The predecessor seeks the composite index, then fetches the live resource IDs with one query per model in the same read transaction. It emits encoded rows and deletion markers in cursor order. A page with 50 reservations, 10 users and four deletion markers requires three SQL reads. Each child transaction stages those resources together with its cursor. A later mutation moves an identity beyond the cursor so the child sees its latest value.
4. The final predecessor read returns the inclusive materialization checkpoint, even on an empty page. The child installs its staged model rows and checkpoint together. Staging permits model references and uniqueness constraints to span pages.
5. The child's `ServiceVersionChain` verifies the predecessor's published checkpoint and adopts the immutable prefix. Reads within that prefix resolve against the predecessor. The child acknowledges the branch point to `ServiceChain` and evaluates the suffix from `caughtUpThrough + 1`. Repeating initialization after an acknowledgement loss preserves both the branch point and subsequent subscriber progress.

`rebuildFrom` evaluates the admitted commands under the child release. Service branches require matching model names and versions.

## First enrollment of an actor projection

1. Activation of `ServiceActorVersionRepo` or `AggregateActorVersionRepo` starts or resumes a bounded import from its own release. Aggregate rows belong to the addressed Aggregate instance. The actor Repo stages all command-derived model rows because a later command can make a previously hidden row visible. It commits each page and cursor together. An owner update moves the changed resource past the cursor and a deletion leaves a marker. Owner execution continues while paging. Sustained writes may keep the actor initializing.
2. The final page supplies the inclusive index and `dispositionChainHash`. The actor Repo installs the complete model view, then asks its actor Chain to record the first valid snapshot checkpoint. This supplies the starting position for contiguous actor publication and socket resume. Private command outcomes and selected history begin with subsequent evaluated commands.
3. The version Chain enrolls the actor for evaluated commands strictly after that checkpoint. With an imported `serviceIndex` of 246 and a published head of 245, it inserts 246 as the actor subscriber cursor. When 247 is published, fanout delivers 247. Repeating enrollment preserves any later acknowledgement. Archive enrollment retains its published-head check because Archive acknowledgement can delete retained command rows.
4. After both acknowledgements, the actor Repo records readiness and notifies its actor Chain. The actor Chain registers the authenticated socket, sends `initializing` and checks the durable status. It sends `ready` to waiting connections when the Repo is ready. Recovery continues independently of the opening tab. A permanent checkpoint conflict surfaces a terminal session error.
5. After `ready`, a fresh Node fetches and durably installs its selected snapshot, then sends `resume` on the same socket using the installed checkpoint. A returning Node resumes from its durable checkpoint, preserving pending commands and producer progress. A fresh Node can accept application commands after installation and push them once live. An existing Node with a valid durable snapshot can execute locally while offline.

## Publication proof and configuration changes

`AggregateChain` reads compacted admitted inputs from a retained
`AggregateVersionChain` with an actual replay acknowledgement that covers the
requested position. The read preserves the admitted input and `finalizedAt`.
Each evaluating release owns its own outcome. Direct execution asks its
addressed `AggregateVersionRepo` for the result. The named predecessor provides
initialization history through the deployment watermark.

- [`readAggregateCommand.ts:24-55`](../../../packages/system-worker/src/AggregateChain/readAggregateCommand.ts#L24-L55) — resolves a compacted position through a VersionChain with durable acknowledgement coverage and reads newer positions locally.
- [`executeDirectSystemAggregateCommand.ts:37-50`](../../../packages/system-worker/src/executeDirectSystemAggregateCommand/executeDirectSystemAggregateCommand.ts#L37-L50) — awaits the addressed AggregateVersionRepo's evaluated result.

ServiceChain reads compacted positions from a ServiceVersionChain whose publication acknowledgement covers the requested index. It reads later commands from its local rows.

- [`readServiceCommand.ts`](../../../packages/system-worker/src/ServiceChain/readServiceCommand.ts) — selects published history or a local admitted command using the compaction boundary.
- [`executeDirectServiceCommand.ts:34-46`](../../../packages/system-worker/src/executeDirectServiceCommand/executeDirectServiceCommand.ts#L34-L46) — returns the addressed ServiceVersionRepo's evaluated outcome.

## Admission capacity and browser retries

A genuinely new admission must fit the 64-command local suffix inside its
admission transaction. Capacity refusal is retryable; it advances neither command
nor producer progress. Covered producer retries remain acknowledgements at capacity.
Browser AggregateNodeSynchronization and ServiceNodeSynchronization map this
capacity signal to `node-admission-uncertain`, preserving their journal and retry
path rather than treating capacity as rejected command authority. Existing Node
wire messages carry the signal unchanged. Aggregate authorization preserves this
capacity failure only when it came from the actual delegated direct command;
authored authorization refusals retain their normal classification.

- [`appendAggregateCommand.ts:16-30`](../../../packages/system-worker/src/AggregateChain/admitAggregateCommands/appendAggregateCommand.ts#L16-L30) — checks new Aggregate suffix capacity before advancing admission position.
- [`appendServiceCommand.ts:16-30`](../../../packages/system-worker/src/ServiceChain/admitServiceCommands/appendServiceCommand.ts#L16-L30) — refuses new Service commands at the uncompacted-suffix bound.
- [`isNodeAdmissionBackpressure.ts:3-12`](../../../packages/browser/src/Node/isNodeAdmissionBackpressure.ts#L3-L12) — recognizes only the two admission-capacity codes with explicit retryable metadata.
- [`AggregateNodeSynchronization.ts:545-556`](../../../packages/browser/src/AggregateNode/AggregateNodeSynchronization.ts#L545-L556) — routes capacity failure through existing uncertain-admission recovery.
- [`ServiceNodeSynchronization.ts:444-453`](../../../packages/browser/src/ServiceNode/ServiceNodeSynchronization.ts#L444-L453) — preserves the equivalent Service Node retry path.

- [`authorizeAggregateSession.ts:167-210`](../../../packages/owner-release-worker/src/AggregateVersionRepo/authorizeAggregateSession/authorizeAggregateSession.ts#L167-L210) — records actual delegated admission-capacity failures and preserves only those failure identities through authorization classification.

## Retry responsibility after local input deletion

Recorded System delivery uses separate AggregateChain and ServiceChain producer
identities plus ordered `(sourceIndex, operationIndex)` checkpoints. Duplicate
positions acknowledge the retained producer position before fresh command checks.
Agent Node Repos allocate a durable dense `producerIndex` with each frozen command;
its counter survives an empty outbox and selected release changes. The receiving
Chain advances that Agent checkpoint with command admission. Direct System calls
allocate a fresh command identity; they do not provide arbitrary lifetime ID lookup.

- [`admitRecordedServiceCommandTx.ts:82-130`](../../../packages/system-worker/src/ServiceChain/admitRecordedServiceCommandTx.ts#L82-L130) — admits fresh Aggregate source positions and stores their checkpoint atomically.
- [`admitRecordedAggregateCommandTx.ts:64-108`](../../../packages/system-worker/src/AggregateChain/admitRecordedAggregateCommandTx.ts#L64-L108) — acknowledges covered Aggregate source positions before admission and advances progress with fresh input.
- [`allocateAgentProducerIndex.ts:6-21`](../../../packages/agent-worker/src/runtime/allocateAgentProducerIndex.ts#L6-L21) — increments the durable producer counter without deriving it from pending rows.
- [`admitServiceAgentCommandTx.ts:68-92`](../../../packages/system-worker/src/ServiceChain/admitServiceAgentCommandTx.ts#L68-L92) — checks dense Agent progress and commits it with fresh admission.
- [`admitAggregateAgentCommandTx.ts:41-70`](../../../packages/system-worker/src/AggregateChain/admitAggregateAgentCommandTx.ts#L41-L70) — commits Agent admission and its producer checkpoint together.

An external request's first observation is retained on its existing pending row
before completion admission. If admission is backpressured, retry uses the stored
observation without reinvoking request code. Successful admission deletes that row
atomically with the external command append. A late callback finds no pending
row and cannot reconstruct or overwrite settled work.

- [`recordExternalOutcomeAndAdmitCommandTx.ts:21-95`](../../../packages/system-worker/src/ServiceChain/recordExternalOutcomeAndAdmitCommandTx.ts#L21-L95) — retains first observation separately, then appends from retained pending authority and deletes it transactionally.
- [`recordExternalOutcomeAndAdmitCommandTx.ts:21-109`](../../../packages/system-worker/src/AggregateChain/recordExternalOutcomeAndAdmitCommandTx.ts#L21-L109) — preserves the first Aggregate observation across append failure and treats missing pending work as settled.

No storage reset or deployed cutover follows from these source changes. Fixed-schema
rollout requires separately authorized empty affected storage, including
SystemRepo's `acceptedSystemSpecs`. Its complete stored `spec` JSON is decoded by
SystemSpecSchema. Aggregate and Service entries use `releases` with predecessor declarations. Previously accepted Aggregate specs with `canonical`
are incompatible. Acceptance still compares and retains whole SystemSpecs, without a
legacy decoder or metadata translation.

- [`systemRepoDbConfig.ts:10-17`](../../../packages/system-worker/src/SystemRepo/systemRepoDbConfig.ts#L10-L17) — stores complete accepted snapshot JSON using SystemSpecSchema as its row codec.

Implementation and
verification status remain in [Plan 277](../../archive/plans/277-plan-canonical-chain-history-handoff.md).
