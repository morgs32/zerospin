---
title: Canonical History Handoff
updated: 2026-12-18
sources:
  - path: packages/owner-release-worker/src/ServiceVersionRepo/replayCommands/replayCommand.ts
    sha: defaa162bb2501c0bdbb0fcdfbffe8e21738f7f4
    lines: 1-163
  - path: packages/system-worker/src/ServiceChain/enrollServiceReleases/enrollServiceReleases.ts
    sha: 321648ffc3f922fb66fd9399d2e234cc94ddb2eb
    lines: 1-132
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
    sha: f4dd35cb0634e6a36bd8df00009983d1dfae25f0
    lines: 1-1113
  - path: packages/system-worker/src/ServiceChain/ServiceChain.ts
    sha: 8294fe3195807b032a756b1342d9d206e73ca14f
    lines: 1-1165
  - path: packages/system-worker/src/makeFanoutQueue/makeFanoutQueue.ts
    sha: bbd44d38eccfd339a014f46b01c729e58e6a425f
    lines: 1-549
  - path: packages/owner-release-worker/src/ServiceVersionRepo/ServiceVersionRepo.ts
    sha: 1ffffca33bf63d60c8dce96c23d3ee42c2901dd9
    lines: 1-513
  - path: packages/system-worker/src/makeFanoutSubscriber/makeFanoutSubscriber.ts
    sha: da73e81eede9e189506c48ea6ad3d0a313254d25
    lines: 1-213
  - path: packages/system-worker/src/ServiceVersionChain/ServiceVersionChain.ts
    sha: d7676026070fbcbeb178094b79eec5992ad84139
    lines: 1-835
  - path: packages/system-worker/src/makeFanoutQueue/makeFanoutQueueStorage.ts
    sha: 10dbb9657ace5e9f2a0590ddcadff203ea4cbd7c
    lines: 1-238
  - path: packages/system-worker/src/AggregateChain/compactAggregateHistory.ts
    sha: 4fc64c51928b70761d84443ec20e2f0fc6b3e562
    lines: 1-61
  - path: packages/owner-release-worker/src/AggregateVersionRepo/AggregateVersionRepo.ts
    sha: 6e022fca970cadd0e01aef5113b0c3ba159c6cdb
    lines: 1-570
  - path: packages/system-worker/src/ServiceChain/readServiceCommand.ts
    sha: 414a07edf9cdd2ebe81dd10eb3f11c2216de67a6
    lines: 1-60
  - path: packages/system-worker/src/AggregateChain/readAggregateCommand.ts
    sha: c2a8585536d2bffc02f68ae59e08513c29150359
    lines: 1-59
  - path: packages/system-worker/src/executeSystemAggregateCommand/executeSystemAggregateCommand.ts
    sha: 06ec51b7e51828f690de26526c96c261921e5fe2
    lines: 1-51
  - path: packages/system-worker/src/executeDirectServiceCommand/executeDirectServiceCommand.ts
    sha: 74293521842cec50537072d64460bd2873922b9b
    lines: 1-46
  - path: packages/system-worker/src/AggregateChain/appendAggregateCommand.ts
    sha: a4f0ecbc2e0999a116a757081757f1203e4183b5
    lines: 1-57
  - path: packages/system-worker/src/ServiceChain/appendServiceCommand.ts
    sha: 3e9448f834f3e5da13428bb60a9868760ada841e
    lines: 1-53
  - path: packages/browser/src/Node/isNodeAdmissionBackpressure.ts
    sha: 7f9e5ed77c9ffa4aeb8dd90bc033451bc4a76cd1
    lines: 1-12
  - path: packages/browser/src/AggregateNode/AggregateNodeSynchronization.ts
    sha: a04f5d9b0129b349b621969570bae8b56088ca33
    lines: 1-1007
  - path: packages/browser/src/ServiceNode/ServiceNodeSynchronization.ts
    sha: f4f1cf551cefb2a49db215bbfd4dba8747d7f614
    lines: 1-875
  - path: packages/system-worker/src/ServiceChain/admitRecordedServiceCommand.ts
    sha: 3391544c3a8588a4dbdcaa125dd0be48a07cd5e8
    lines: 1-89
  - path: packages/system-worker/src/AggregateChain/admitRecordedAggregateCommand.ts
    sha: 36eae59f67c0c00becd5e8049c546df5ae689bfc
    lines: 1-96
  - path: packages/agent-worker/src/runtime/allocateAgentPushIndex.ts
    sha: e32393c9e11936b6f95f71505247645f01919106
    lines: 1-21
  - path: packages/system-worker/src/ServiceChain/admitServiceAgentCommandTx.ts
    sha: a98b708255828e1eb8eb3f64da9d5087211186ac
    lines: 1-90
  - path: packages/system-worker/src/AggregateChain/admitAggregateAgentCommandTx.ts
    sha: f7798156bcf81725c1135837da62227b6bf6592a
    lines: 1-73
  - path: packages/system-worker/src/ServiceChain/admitExternalContinuation.ts
    sha: b9b5fa778d4761f15275f8c62d807cbd9174c989
    lines: 1-218
  - path: packages/system-worker/src/AggregateChain/admitExternalContinuation.ts
    sha: f9c1b50db2eb5fc8da9625b38e983f6f9d508c7c
    lines: 1-216
  - path: packages/owner-release-worker/src/AggregateVersionRepo/authorizeAggregateSession/authorizeAggregateSession.ts
    sha: 6ea4d758390e5208fb276cd0aaba0141a025387a
    lines: 1-214
  - path: packages/system-worker/src/SystemRepo/systemRepoDbConfig.ts
    sha: 1d0732af32624cf44bf5fe674a135b07ff4cff9d
    lines: 1-138
  - path: packages/system-worker/src/AggregateChain/enrollAggregateReleases/enrollAggregateReleases.ts
    sha: 4ae24cda98069ff0aef40c9ef166af1a1fb5e947
    lines: 1-62
  - path: packages/owner-release-worker/src/AggregateVersionRepo/initializeAggregatePredecessor.ts
    sha: 28a5245b5771f8d5d6bc8c974d79cfeda6c6201e
    lines: 1-164
  - path: packages/system-worker/src/AggregateChain/readAggregateBranchPage/readAggregateBranchPage.ts
    sha: 1db741813a3fa792d0fe0781acc6cc83970b8df5
    lines: 1-39
  - path: packages/system-worker/src/AggregateChain/acknowledgeAggregateBranch/acknowledgeAggregateBranch.ts
    sha: 9610227dcf176d6f34d031d9fa73426b2551cac4
    lines: 1-68
  - path: packages/system-worker/src/AggregateChain/executeCommandsThrough/executeCommandsThrough.ts
    sha: 57ca2d618d46bb2bf33dc345aa011bcbd41d6ed5
    lines: 1-50
  - path: packages/system-worker/src/AggregateVersionChain/initializeBranchHistory/initializeBranchHistory.ts
    sha: 241ffe4a3efd0b1bcc897da637086b8ed5921fc3
    lines: 1-136
  - path: packages/system-worker/src/resourceBranch/readResourceChangePage.ts
    sha: cc8238d0d7c74b3281a91060f906ff4181808e51
    lines: 1-190
  - path: packages/system-worker/src/resourceBranch/importBranchPage.ts
    sha: 5c87b5f00d95801ac962073c541794181d7df0c2
    lines: 1-144
---

`AggregateChain` and `ServiceChain` retain their local admitted-command suffixes.
Each Chain pins compaction while a branch pages its predecessor. The final
resource page determines the branch point. Each Chain fixes a rebuild’s
watermark at enrollment and compacts finalized commands once release coverage
and publication are durable.

## Trigger

1. `makeSystem` validates Aggregate and Service predecessors.
   - [`validateReleaseRegistries.ts:21-74`](../../../packages/core/src/system/make/makeSystem/validateReleaseRegistries.ts#L21-L74) — requires a registered earlier predecessor for each child release of either owner.
2. `AggregateChain` enrolls newly listed releases at startup and when a hosted deployment reaches an already-running Chain.
   - [`enrollAggregateReleases.ts:39-46`](../../../packages/system-worker/src/AggregateChain/enrollAggregateReleases/enrollAggregateReleases.ts#L39-L46) — passes the current compaction floor and admitted position to each release’s enrollment.
3. `SystemRepo` delivers hosted Service membership, including omissions, to each affected `ServiceChain`. Self-hosted Chains read the configured release inventory during startup.
   - [`enrollServiceReleases.ts`](../../../packages/system-worker/src/ServiceChain/enrollServiceReleases/enrollServiceReleases.ts) — stores the Service branch floor or rebuild watermark with the new subscriber.

## Aggregate predecessor and replay

```mermaid
sequenceDiagram
  participant Child as Child AggregateVersionRepo
  participant Chain as AggregateChain
  participant Parent as Predecessor AggregateVersionRepo
  participant History as Child AggregateVersionChain
  participant Previous as Predecessor AggregateVersionChain
  alt branchFrom
    loop Until the final resource page
      Child->>Chain: readAggregateBranchPage(version, cursor)
      Chain->>Parent: readPage(cursor, pendingBranchFloor)
      Child->>Child: importBranchPage(page) and storage.sync()
    end
    Child->>History: initializeBranchHistory(checkpoint)
    opt caughtUpThrough > 0
      History->>Previous: getEvaluatedCommand(caughtUpThrough)
    end
    Child->>Chain: acknowledgeAggregateBranch(version, caughtUpThrough)
  else rebuildFrom
    Child->>Chain: prepareAggregatePredecessor(version)
    opt Rebuild still owes positions through the watermark
      Child->>Chain: catchupAggregatePredecessor(version)
      Child->>Previous: getEvaluatedCommandPage(afterIndex, maxIndex)
      Child->>Child: replayCommands(rows) and publishThrough(lastIndex)
    end
  end
```

## Annotated workflow steps

1. The child starts or resumes paging the named predecessor for the same `aggregateId`, including when the floor is zero.
   - [`initializeAggregatePredecessor.ts:126-135`](../../../packages/owner-release-worker/src/AggregateVersionRepo/initializeAggregatePredecessor.ts#L126-L135) — requests pages from the saved cursor until it finds a committed checkpoint.
2. `AggregateChain` passes the pinned compaction floor to the predecessor. Each page reads current resources, deletion markers and the materialization head in one transaction.
   - [`readAggregateBranchPage.ts:25-38`](../../../packages/system-worker/src/AggregateChain/readAggregateBranchPage/readAggregateBranchPage.ts#L25-L38) — resolves the declared predecessor and passes the pending branch floor.
   - [`readResourceChangePage.ts:49-102`](../../../packages/system-worker/src/resourceBranch/readResourceChangePage.ts#L49-L102) — returns the inclusive checkpoint when the page reaches the end of the change index.
3. The child stages each page with its cursor. The final transaction installs the resources, `caughtUpThrough` and `dispositionChainHash`. A restart resumes from the last committed page.
   - [`importBranchPage.ts:55-84`](../../../packages/system-worker/src/resourceBranch/importBranchPage.ts#L55-L84) — stages the changes and records the final head with the cursor inside the transaction.
4. The child asks its own `AggregateVersionChain` to adopt the checkpoint. A repeated call with the same stored branch point succeeds.
   - [`initializeBranchHistory.ts:53-64`](../../../packages/system-worker/src/AggregateVersionChain/initializeBranchHistory/initializeBranchHistory.ts#L53-L64) — checks a previously stored branch point before starting adoption.
5. For a positive checkpoint, the child’s `AggregateVersionChain` verifies the predecessor’s published `dispositionChainHash` at that exact position. Genesis uses the known genesis hash. If publication lags, startup retries from the committed final page.
   - [`initializeBranchHistory.ts:71-101`](../../../packages/system-worker/src/AggregateVersionChain/initializeBranchHistory/initializeBranchHistory.ts#L71-L101) — reads the predecessor’s evaluated command, checks the hash and adopts the verified checkpoint.
6. `AggregateChain` records the acknowledged position and releases the pin in one transaction. Replay to the child begins at `caughtUpThrough + 1`. Repeating the acknowledgement preserves later replay progress.
   - [`acknowledgeAggregateBranch.ts:34-60`](../../../packages/system-worker/src/AggregateChain/acknowledgeAggregateBranch/acknowledgeAggregateBranch.ts#L34-L60) — checks for a repeated acknowledgement, commits the branch point under alarm protection and makes suffix replay eligible.
7. A rebuild reads its declared predecessor and fixed enrollment watermark. It republishes any locally materialized prefix left by an interrupted startup.
   - [`initializeAggregatePredecessor.ts:58-69`](../../../packages/owner-release-worker/src/AggregateVersionRepo/initializeAggregatePredecessor.ts#L58-L69) — requests the fixed position and drains publication through the existing local head.
8. If the rebuild still needs commands, it asks `AggregateChain` to catch the predecessor’s publication up through the watermark.
   - [`initializeAggregatePredecessor.ts:69-78`](../../../packages/owner-release-worker/src/AggregateVersionRepo/initializeAggregatePredecessor.ts#L69-L78) — calls predecessor catch-up before acquiring the history reader.
9. The child reads bounded evaluated command pages from the predecessor’s `AggregateVersionChain`.
   - [`initializeAggregatePredecessor.ts:79-91`](../../../packages/owner-release-worker/src/AggregateVersionRepo/initializeAggregatePredecessor.ts#L79-L91) — passes the deployment watermark as `maxIndex`.
10. The rebuild evaluates those admitted commands with its own release and publishes each page before advancing.
    - [`initializeAggregatePredecessor.ts:93-103`](../../../packages/owner-release-worker/src/AggregateVersionRepo/initializeAggregatePredecessor.ts#L93-L103) — executes replay and drains its output through the last index of the page.

`AggregateChain` continues original execution in index order during import.
A command addressed to the child can wait for its startup while the child
reads the predecessor’s earlier state. The recovery alarm also opens pending
branches independently of client traffic.

- [`executeCommandsThrough.ts:39-50`](../../../packages/system-worker/src/AggregateChain/executeCommandsThrough/executeCommandsThrough.ts#L39-L50) — drains original delivery through the requested admitted position.
- [`AggregateChain.ts:183-211`](../../../packages/system-worker/src/AggregateChain/AggregateChain.ts#L183-L211) — opens each branch that still holds a compaction pin, including a release removed from ordinary replay.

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
   - [`makeFanoutQueue.ts:229-241`](../../../packages/system-worker/src/makeFanoutQueue/makeFanoutQueue.ts#L229-L241) — opens the release subscriber and calls its receive method.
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
addressed `AggregateVersionRepo` for the result. The named predecessor supplies the branch’s
inherited history through its final page checkpoint or the rebuild’s inputs
through its deployment watermark.

- [`readAggregateCommand.ts:24-55`](../../../packages/system-worker/src/AggregateChain/readAggregateCommand.ts#L24-L55) — resolves a compacted position through a VersionChain with durable acknowledgement coverage and reads newer positions locally.
- [`executeSystemAggregateCommand.ts:37-50`](../../../packages/system-worker/src/executeSystemAggregateCommand/executeSystemAggregateCommand.ts#L37-L50) — awaits the addressed AggregateVersionRepo's evaluated result.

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

- [`appendAggregateCommand.ts:16-30`](../../../packages/system-worker/src/AggregateChain/appendAggregateCommand.ts#L16-L30) — checks new Aggregate suffix capacity before advancing admission position.
- [`appendServiceCommand.ts:16-30`](../../../packages/system-worker/src/ServiceChain/appendServiceCommand.ts#L16-L30) — refuses new Service commands at the uncompacted-suffix bound.
- [`isNodeAdmissionBackpressure.ts:3-12`](../../../packages/browser/src/Node/isNodeAdmissionBackpressure.ts#L3-L12) — recognizes only the two admission-capacity codes with explicit retryable metadata.
- [`AggregateNodeSynchronization.ts:545-556`](../../../packages/browser/src/AggregateNode/AggregateNodeSynchronization.ts#L545-L556) — routes capacity failure through existing uncertain-admission recovery.
- [`ServiceNodeSynchronization.ts:444-453`](../../../packages/browser/src/ServiceNode/ServiceNodeSynchronization.ts#L444-L453) — preserves the equivalent Service Node retry path.

- [`authorizeAggregateSession.ts:167-210`](../../../packages/owner-release-worker/src/AggregateVersionRepo/authorizeAggregateSession/authorizeAggregateSession.ts#L167-L210) — records actual delegated admission-capacity failures and preserves only those failure identities through authorization classification.

## Retry responsibility after local input deletion

The destination AggregateChain or ServiceChain keeps the latest admitted
`(sourceIndex, operationIndex, destinationIndex)` per source Chain. Each source
sends the oldest unresolved position per destination across releases. The
destination reads local or published history to verify an equal-position retry
and recover its canonical `id`. A lower position is stale and gets no assignment.
The source saves `destinationOutcome` before advancing to the next admission.
A pending continuation cannot delay that next admission.

Agent Node Repos allocate a dense `pushIndex` with each frozen command for the
installed `agentVersion`. The index survives an empty outbox and same-version
initialization retries. The receiving Chain verifies its locally installed version
before acknowledging a covered push and advances the checkpoint on fresh admission. Direct System calls
allocate a fresh command identity; they do not provide arbitrary lifetime ID lookup.

- [admitRecordedServiceCommand.ts](../../../packages/system-worker/src/ServiceChain/admitRecordedServiceCommand.ts) — recovers the original Service ID and checks the exact frozen input at the checkpoint’s destination index.
- [admitRecordedAggregateCommand.ts](../../../packages/system-worker/src/AggregateChain/admitRecordedAggregateCommand.ts) — advances the source checkpoint with the append and reads the admitted Aggregate command on retry.
- [`allocateAgentPushIndex.ts:6-21`](../../../packages/agent-worker/src/runtime/allocateAgentPushIndex.ts#L6-L21) — increments the durable producer counter without deriving it from pending rows.
- [`admitServiceAgentCommandTx.ts:68-92`](../../../packages/system-worker/src/ServiceChain/admitServiceAgentCommandTx.ts#L68-L92) — checks dense Agent progress and commits it with fresh admission.
- [`admitAggregateAgentCommandTx.ts:41-70`](../../../packages/system-worker/src/AggregateChain/admitAggregateAgentCommandTx.ts#L41-L70) — commits Agent admission and its producer checkpoint together.

The pinned version repo records the first external outcome and stores the full
continuation before calling its Chain. After a lost acknowledgement the Chain
looks up the admitted command and original payload failure in its retained
suffix or published history. An exact redelivery returns the original index.
Different content under the same ID produces a conflict.

- [Service continuation admission](../../../packages/system-worker/src/ServiceChain/admitExternalContinuation.ts)
- [Aggregate continuation admission](../../../packages/system-worker/src/AggregateChain/admitExternalContinuation.ts)

No storage reset or deployed cutover follows from these source changes. Fixed-schema
rollout requires separately authorized empty affected storage, including
SystemRepo's `acceptedSystemSpecs`. Its complete stored `spec` JSON is decoded by
SystemSpecSchema. Aggregate and Service entries use `releases` with predecessor declarations. Previously accepted Aggregate specs with `canonical`
are incompatible. Acceptance still compares and retains whole SystemSpecs, without a
legacy decoder or metadata translation.

- [`systemRepoDbConfig.ts:10-17`](../../../packages/system-worker/src/SystemRepo/systemRepoDbConfig.ts#L10-L17) — stores complete accepted snapshot JSON using SystemSpecSchema as its row codec.

Implementation and
verification status remain in [Plan 277](../../archive/plans/277-plan-canonical-chain-history-handoff.md).
