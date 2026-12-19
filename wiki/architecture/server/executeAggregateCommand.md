---
title: Aggregate Command Execution
updated: 2026-12-18
sources:
  - path: packages/system-worker/src/AggregateVersionRepo/readAggregateMaterializationHead.ts
    sha: 88098a7318aeb053b66d3e8a3a170011fd1069c6
    lines: 1-24
  - path: packages/system-worker/src/SystemApi/executeSystemAggregateCommand/executeSystemAggregateCommand.ts
    sha: 4da85234c33b3dfb9da038039ee58845616c77cf
    lines: 1-39
  - path: packages/system-worker/src/AggregateVersionRepo/utils/executeAggregateCommandTx.ts
    sha: 47d59f6323aafcf72fd4c32dd75f539ddc4820a8
    lines: 1-133
  - path: packages/system-worker/src/AggregateVersionRepo/materializeCommandTx.ts
    sha: 64c0eeb9f7e69cb9072462db939f1bd6ebb62812
    lines: 1-125
  - path: packages/system-worker/src/AggregateVersionRepo/utils/retainEvaluatedCommandTx.ts
    sha: 3733c9296b3cd11cf15d6138901b0c3977dcf0c4
    lines: 1-45
  - path: packages/owner-release-worker/src/AggregateVersionRepo/finalizeCommand/finalizeCommand.ts
    sha: ac7d5f247a4f30eedcd99c642b5128e2c18e1b82
    lines: 1-149
  - path: packages/system-worker/src/AggregateVersionRepo/utils/resolveAggregateExecution.ts
    sha: 4641e91c98ac2da80fe2c5880dfcb8869e49f51c
    lines: 1-143
  - path: packages/system-worker/src/AggregateVersionRepo/utils/evaluateAggregateCommand.ts
    sha: 042c4c6cb648197e18554e79f3746de7c4fb9c12
    lines: 1-61
  - path: packages/core/src/contracts/evaluateContract.ts
    sha: 9ab04774faac334f14d6ef7a8d0e7b4f531bafb7
    lines: 1-91
  - path: packages/system-worker/src/AggregateVersionRepo/utils/prepareAggregateOutput.ts
    sha: 2e4264f884f094d848f9a387b8d4628daada1fce
    lines: 1-58
  - path: packages/system-worker/src/AggregateVersionRepo/utils/applyAggregateOperationsTx.ts
    sha: 05ada0625e10d68db5657bfb5984b0e3c6e9238c
    lines: 1-56
  - path: packages/system-worker/src/externalOperations/prepareExternalOperation.ts
    sha: a43ff05834756b5ce88efe68067d5f1de90411a0
    lines: 1-128
  - path: packages/system-worker/src/externalOperations/makeInvocationDispatch.ts
    sha: 32f1c77f13d5db6e547995f6ed85f0cc1b8add40
    lines: 1-116
  - path: packages/system-worker/src/AggregateChain/readAdmittedAggregateCommand.ts
    sha: 457726d3b42c80a29d4657b916338853a406d2b9
    lines: 1-28
  - path: packages/system-worker/src/AggregateVersionRepo/utils/makeEvaluatedAggregateCommand.ts
    sha: f8e990c84d82b3cf8f2976d2ba5ab6b53eb105f5
    lines: 1-49
  - path: packages/system-worker/src/AggregateVersionChain/evaluatedAggregateCommand.ts
    sha: 89662fbdfe4f2b4fc84d9a15cdf4baf5881cc43c
    lines: 1-190
  - path: packages/system-worker/src/AggregateVersionChain/validateEvaluatedCommandPublication.ts
    sha: 8470d58d91dbe75e39d47925bbcb5c9fa83c7dbc
    lines: 21-93
  - path: packages/system-worker/src/AggregateVersionRepo/aggregateVersionRepoDbConfig.ts
    sha: ee887c5cf59c5058d436eecb0bb651742c9c94f3
    lines: 1-21
  - path: packages/owner-release-worker/src/AggregateVersionRepo/readEvaluatedCommand/readEvaluatedCommand.ts
    sha: b0b0d11c07e37480058695769107ba769397ad08
    lines: 1-15
  - path: packages/system-worker/src/AggregateChain/recordOriginalCommandOutcomeTx.ts
    sha: a5bd4310434d8ba386b3dac7eb0492a875ea6331
    lines: 1-144
  - path: packages/owner-release-worker/src/AggregateVersionRepo/finalizeCommand/finalizeCommandRows.ts
    sha: 420cfc5d012ff3c66e5e2b67fd32c66c7928348d
    lines: 1-51
  - path: packages/owner-release-worker/src/AggregateVersionRepo/validateCommandIdentity.ts
    sha: e1229dd21f1ed09389167288b4cd34610a9ceb45
    lines: 1-77
  - path: packages/system-worker/src/makeOutboxQueue/makeOutboxQueue.ts
    sha: d9813277f3d30ed60df15856866f001b2a1da5be
    lines: 1-305
  - path: packages/system-worker/src/AggregateChain/AggregateChain.ts
    sha: ba48eaa0d4db2ed5300e44d92209cacc0d782b8c
    lines: 1-1142
  - path: packages/owner-release-worker/src/AggregateVersionRepo/AggregateVersionRepo.ts
    sha: 6e022fca970cadd0e01aef5113b0c3ba159c6cdb
    lines: 1-570
  - path: packages/owner-release-worker/src/AggregateVersionRepo/awaitEvaluatedCommand/awaitEvaluatedCommand.ts
    sha: 4fb1a513f60426684576b52d2a89080f9cba8c4b
    lines: 1-43
  - path: packages/owner-release-worker/src/AggregateVersionRepo/catchupMaterialization/catchupMaterialization.ts
    sha: 08815a0e33e8b7f8c77c5589433cd5286daa064d
    lines: 1-18
  - path: packages/system-worker/src/AggregateChain/admitExternalContinuation.ts
    sha: f9c1b50db2eb5fc8da9625b38e983f6f9d508c7c
    lines: 1-216
  - path: packages/system-worker/src/AggregateVersionRepo/utils/readAggregateCommandTx.ts
    sha: c8b5abf229386244597bad820a86bdad74f45566
    lines: 1-81
  - path: packages/system-worker/src/aggregateProjection/applyEvaluatedCommands/prepareEvaluatedCommandForReplay.ts
    sha: 9e172d9c426d8cae191c33f7a6a260f28c21f8f1
    lines: 45-73
  - path: packages/core/src/contracts/CommandOutcomeSchema.ts
    sha: e6c7d66d7a6e54748326887c7c515a9aa70edd7c
    lines: 1-18
  - path: packages/core/src/contracts/withCommandEvaluationClock.ts
    sha: 87c07eb631723e50030ba48f37a35e2d2f315c47
    lines: 9-20
  - path: packages/system-worker/src/aggregateDispositionChainHash/aggregateDispositionChainHash.ts
    sha: 8c618b6992fad89c528ff1b1c3732cd93d16b4a2
    lines: 24-44
  - path: packages/system-worker/src/externalOperations/resolveWorkContract.ts
    sha: 5746d5b653948378f462a85501e7f2c3619059cb
    lines: 1-30
  - path: packages/system-worker/src/AggregateVersionChain/AggregateVersionChain.ts
    sha: cedf1d8b3ddf46e252ae4cf1430ce476c0a23b8e
    lines: 1-659
  - path: packages/system-worker/src/AggregateChain/compactAggregateHistory.ts
    sha: 4fc64c51928b70761d84443ec20e2f0fc6b3e562
    lines: 1-61
  - path: packages/system-worker/src/AggregateChain/readAggregateCommand.ts
    sha: c2a8585536d2bffc02f68ae59e08513c29150359
    lines: 20-57
  - path: packages/system-worker/src/AggregateChain/getPublishedAggregateHistory.ts
    sha: 8775ec91ccb2c4ec4616ed1c1a4588dc28ae3322
    lines: 18-32
  - path: packages/system-worker/src/executeSystemAggregateCommand/executeSystemAggregateCommand.ts
    sha: 06ec51b7e51828f690de26526c96c261921e5fe2
    lines: 1-51
  - path: packages/system-worker/src/externalOperations/invocationRunner.ts
    sha: 417409dc994c138e56ee6fe2bcc70a2e871995f3
    lines: 1-377
  - path: packages/system-worker/src/AggregateChain/applyOriginalSessionAccess/applyOriginalSessionAccess.ts
    sha: 0c4a76eab4b831e09bfd17fb3994c90419683d04
    lines: 1-36
---

AggregateVersionRepo evaluates synchronous command guards/programs and applies model
operations. Its single complete VersionChain publication contains **all operations**:
model mutations, command deliveries and external assignments in one ordered `operations` union. The original finalization reply
returns this same full admitted `IEvaluatedAggregateCommand` to AggregateChain, which enqueues each external assignment on the pinned AggregateVersionRepo.

## Trigger

1. AggregateChain selects the oldest admitted command with null commands.outcome.
   - [`AggregateChain`](../../../packages/system-worker/src/AggregateChain/AggregateChain.ts) — selects the retained `aggregateVersion` and acquires its `finalizeCommandSubscriber` capability.

```mermaid
sequenceDiagram
  autonumber
  participant AggregateChain
  participant AggregateVersionRepo
  participant AggregateVersionChain
  participant external
  AggregateChain->>AggregateVersionRepo: finalizeCommandSubscriber.receive(...)
  AggregateVersionRepo->>AggregateVersionRepo: finalizeCommand(...)
  alt Committed duplicate after pending publication deletion
    AggregateVersionRepo->>AggregateVersionChain: history.getEvaluatedCommand(...)
    AggregateVersionChain-->>AggregateVersionRepo: complete retained evaluated command
  else Fresh command
    opt Protected Aggregate Actor
      AggregateVersionRepo->>AggregateVersionRepo: checkSessionAccess(...)
      AggregateVersionRepo->>AggregateChain: chain.applyOriginalSessionAccess(...)
    end
    AggregateVersionRepo->>AggregateVersionRepo: materializeCommandTx(...)
    AggregateVersionRepo->>AggregateVersionChain: chain.appendEvaluatedCommands(...)
  end
  AggregateVersionRepo-->>AggregateChain: complete original output
  AggregateChain->>AggregateChain: recordOriginalCommandOutcomeTx(...)
  AggregateChain->>AggregateVersionRepo: repo.enqueueInvocation(...)
  AggregateVersionRepo-->>AggregateChain: acknowledgedEnqueueIndex
  AggregateVersionRepo->>external: external.request(...)
  external-->>AggregateVersionRepo: provider response or failure
  AggregateVersionRepo->>AggregateVersionRepo: buildExternalContinuation(...)
  AggregateVersionRepo->>AggregateChain: chain.admitExternalContinuation(...)
  AggregateChain-->>AggregateVersionRepo: aggregateIndex
```

## Annotated workflow steps

1. Deliver one admitted original through the bound receiving capability.
   - [`AggregateChain`](../../../packages/system-worker/src/AggregateChain/AggregateChain.ts) — routes the selected pending original by its immutable release.
2. Check committed progress before declaration lookup; fresh execution catches up predecessors and rechecks under its permit.
   - [`finalizeCommand.ts:1-109`](../../../packages/owner-release-worker/src/AggregateVersionRepo/finalizeCommand/finalizeCommand.ts#L1-L109) — validates owner/input, reads the checkpoint and keeps recovery RPCs outside the execution permit.
3. A duplicate whose local publication is deleted requests its exact VersionChain history evaluated command.
   - [`readEvaluatedCommand.ts:7-15`](../../../packages/owner-release-worker/src/AggregateVersionRepo/readEvaluatedCommand/readEvaluatedCommand.ts#L7-L15) — requires the complete result from findEvaluatedCommand and refuses missing committed output.
4. Recover all model/external operations and timestamps without reevaluation.
   - [`evaluatedAggregateCommand.ts:13-43`](../../../packages/system-worker/src/AggregateVersionChain/evaluatedAggregateCommand.ts#L13-L43) — defines the full evaluated command used for publication, history and original replies.
5. After predecessor replay, check the verified user on a fresh protected Actor original under the execution permit.
   - [`finalizeCommand.ts:88-127`](../../../packages/owner-release-worker/src/AggregateVersionRepo/finalizeCommand/finalizeCommand.ts#L88-L127) — rechecks the materialization head and obtains the access timestamp only for a fresh protected original.
6. Ask AggregateChain to compare that decision with the grant bound to the admitted command's Node.
   - [`AggregateChain.applyOriginalSessionAccess`](../../../packages/system-worker/src/AggregateChain/applyOriginalSessionAccess/applyOriginalSessionAccess.ts) — uses the immutable producer grant as the expected identity and forbids creating a replacement.
7. Fresh execution commits resources or refusal, checkpoint and complete publication in one synchronous transaction.
   - [`retainEvaluatedCommandTx.ts:1-42`](../../../packages/system-worker/src/AggregateVersionRepo/utils/retainEvaluatedCommandTx.ts#L1-L42) — stores the full operation batch alongside checkpoint advancement in the resource transaction.
8. Publish that evaluated command independently of original RPC return.
   - [`AggregateVersionRepo.ts:1-373`](../../../packages/owner-release-worker/src/AggregateVersionRepo/AggregateVersionRepo.ts#L1-L373) — registers pending publication for alarm recovery and preserves explicit replay waits.
9. Return full committed output to the calling admission Chain.
   - [`finalizeCommandRows.ts:1-28`](../../../packages/owner-release-worker/src/AggregateVersionRepo/finalizeCommand/finalizeCommandRows.ts#L1-L28) — preserves the complete finalization result.
10. Set `commands.outcome`, advance only `commandProgress.finalizedThroughIndex` and retain pending command deliveries and external assignments with the parent Aggregate position atomically before dispatch. Preserve `commandProgress.admittedThroughIndex`.
    - [`recordOriginalCommandOutcomeTx.ts:74-144`](../../../packages/system-worker/src/AggregateChain/recordOriginalCommandOutcomeTx.ts#L74-L144) — validates the immediate predecessor, retains outcome and finalization progress, then freezes complete pending deliveries without changing admission progress. Equal outcomes return before these writes.
11. The AggregateChain alarm starts a separate delivery for each release with pending assignments.
    - [`deliver`](../../../packages/system-worker/src/externalOperations/makeInvocationDispatch.ts#L76-L114) — sends `acknowledgedEnqueueIndex + 1` and reads the next assignment only after committing coverage.
12. AggregateVersionRepo acknowledges the invocation and its enqueue cursor after both commit.
    - [`enqueueInvocation`](../../../packages/system-worker/src/externalOperations/invocationRunner.ts#L280-L294) — arms recovery before committing the assignment and returning coverage.
13. The AggregateVersionRepo alarm claims each non-live invocation. A saved `externalOutcome` or submission skips the provider request.
    - [`makeInvocationRunner`](../../../packages/system-worker/src/externalOperations/invocationRunner.ts#L270-L278) — starts independent background work for each pending `enqueueIndex` without a live request.
    - [`requestInvocation`](../../../packages/system-worker/src/externalOperations/invocationRunner.ts#L109-L130) — selects the exact external declaration and provides its release Layer and pinned read capability.
14. Record the external outcome. Recovery uses this observation if execution stops before mapping.
    - [`run`](../../../packages/system-worker/src/externalOperations/invocationRunner.ts#L184-L199) — persists the response or request failure and marks the row observed.
15. Select the registered branch and store the complete ordinary System command and any payload failure.
    - [`run`](../../../packages/system-worker/src/externalOperations/invocationRunner.ts#L200-L230) — maps the saved observation, binds the parent position and persists the exact submission.
16. AggregateVersionRepo calls `admitExternalContinuation` with the stored submission.
    - [`run`](../../../packages/system-worker/src/externalOperations/invocationRunner.ts#L233-L263) — sends the saved command and retains a verified content conflict for this ID.
17. AggregateVersionRepo deletes the stored submission after validating the returned `aggregateIndex` exceeds `parentAggregateIndex`. An invalid acknowledgement leaves the submission available for redelivery.
    - [`AggregateChain.admitExternalContinuation`](../../../packages/system-worker/src/AggregateChain/admitExternalContinuation.ts#L138-L215) — returns the admitted index, recovers an exact duplicate from local or published history and rejects different content.

A predecessor's final branch page must be usable by `AggregateVersionChain.initializeBranchHistory`. When AggregateChain requests a branch floor, `AggregateVersionRepo.readPage` waits for publication through the returned checkpoint after closing the resource read transaction. Projection enrollment can read resources without this wait.

- [`AggregateVersionRepo.readPage`](../../../packages/owner-release-worker/src/AggregateVersionRepo/AggregateVersionRepo.ts#L449-L477) — drains the publication outbox through `checkpoint.caughtUpThrough` for the final branch page.

AggregateVersionRepo reads its current materializationHead before catch-up and fresh
evaluation. The head contains only singletonId, aggregateIndex and dispositionChainHash;
command identity is recovered from admitted commands and complete evaluated commands.

- [`readAggregateMaterializationHead.ts:9-24`](../../../packages/system-worker/src/AggregateVersionRepo/readAggregateMaterializationHead.ts#L9-L24) — reads singleton slot 1 or returns the aggregate genesis position/hash, with no commandId field.

## Protected originals

At `aggregateIndex` N, `finalizeCommand` replays through N − 1 before
checking [current access](./SelectedViews.md#protected-aggregate-access).
The local execution permit covers the check. The synchronous
`materializeCommandTx` starts after the access RPC returns.

- If the check is unavailable, the admitted command keeps `outcome: null`.
  AggregateChain retries it in order. Later originals on this Aggregate
  wait until this position finalizes.
- If access ended or the producer's grant changed, the original retains
  its `id` and `aggregateIndex`. `outcome.result` records a
  `session-access-revoked` Failure without running the command program.
- Recovery of a committed original reads the evaluated command even if
  access has since changed. Replay preserves an original access refusal
  and never calls today's access policy for past work.

- [`finalizeCommand.ts:77-96`](../../../packages/owner-release-worker/src/AggregateVersionRepo/finalizeCommand/finalizeCommand.ts#L77-L96) — recovers already materialized positions before evaluating current access.
- [`finalizeCommand.ts:127-149`](../../../packages/owner-release-worker/src/AggregateVersionRepo/finalizeCommand/finalizeCommand.ts#L127-L149) — awaits both checks before entering synchronous materialization.
- [`materializeCommandTx.ts:76-125`](../../../packages/system-worker/src/AggregateVersionRepo/materializeCommandTx.ts#L76-L125) — retains denial as a Failure and derives replay denial from the original outcome.

## Compacted admitted history

`AggregateChain` keeps each finalized command until the listed releases that
receive that position from `AggregateChain` have acknowledged it and at least one
`AggregateVersionChain` proves durable publication. A pending branch pins
compaction at the floor saved at enrollment. Its predecessor supplies evaluated
history through the checkpoint on its final resource page. A rebuild evaluates
the predecessor’s commands through its fixed enrollment watermark. Acknowledgement
and advancement of `commandProgress.compactedThroughIndex` commit together with
local deletion.

Compacted reads use the admitted input and its stable `outcome.finalizedAt` from
a VersionChain with a covering acknowledgement. The addressed
`AggregateVersionRepo` supplies the evaluated `outcome` for direct invocations.
The [history handoff workflow](./CanonicalHistoryHandoff.md) describes enrollment
and compaction.

- [`compactAggregateHistory.ts:14-54`](../../../packages/system-worker/src/AggregateChain/compactAggregateHistory.ts#L14-L54) — bounds deletion by finalization, durable publication and every listed release's replay obligation.
- [`readAggregateCommand.ts:30-57`](../../../packages/system-worker/src/AggregateChain/readAggregateCommand.ts#L30-L57) — reads a command at its original position from the compacted prefix or the local suffix.
- [`getPublishedAggregateHistory.ts:18-32`](../../../packages/system-worker/src/AggregateChain/getPublishedAggregateHistory.ts#L18-L32) — selects a VersionChain using its durable `acknowledgedAggregateIndex`.
- [`executeSystemAggregateCommand.ts:37-50`](../../../packages/system-worker/src/executeSystemAggregateCommand/executeSystemAggregateCommand.ts#L37-L50) — returns the addressed AggregateVersionRepo's evaluated outcome.
- [`validateCommandIdentity.ts:39-62`](../../../packages/owner-release-worker/src/AggregateVersionRepo/validateCommandIdentity.ts#L39-L62) — compares decoded admitted fields and finalizedAt separately from release-local results.

## History, projections and failures

VersionChain history and complete fanout retain external descriptions for exact reply
recovery. Projection Repos apply model operations only and publish selected output;
they never evaluate external programs or transmit frozen descriptions to clients.
Replay retains its receiving release's outcome/model operations and drops external
emissions. Original output can differ from another release's output. AggregateChain
consumes the full reply transiently and retains no originalExecutions, model-operation history or dispositionChainHash. AVC retains complete evaluated command
equality; AggregateChain compares every immutable admitted field and its retained original outcome.

Public refusal rolls back business writes and has empty operation arrays. Infrastructure
failure commits no progress and retains the complete Cause. A missing historical
request implementation remains an explicit recovery failure; there is no latest-version
route, database-bearing external program or exactly-once provider guarantee.

History, publication and identity RPCs run outside SQL transactions.
AggregateVersionChain holds its append permit across Archive writes and the
published-head transaction.

`IEvaluatedAggregateCommand` preserves the admitted command’s canonical `id`,
payload, contract version, Aggregate identity, kind, applicable provenance and
position. Actor commands retain the complete Node tuple. An external continuation
is an ordinary System command with the mapped payload or the original
`payloadFailure` when mapping failed. Its `aggregateVersion` stays the original
admission release; the bound AggregateVersionRepo/AggregateVersionChain identifies
the evaluating release. `outcome` is `{ result: Success | Failure, finalizedAt }`.
Source model writes and projection model writes use that one `outcome.finalizedAt`;
selected history retains no redundant clock column because selected deltas already
carry resulting resource timestamps. Neither result branch retains a
timestamp, and no separate Aggregate execution-start sample remains.

- [`evaluatedAggregateCommand.ts:13-43`](../../../packages/system-worker/src/AggregateVersionChain/evaluatedAggregateCommand.ts#L13-L43) — defines the complete admitted value and operations without repeated parent context.
- [`readAggregateCommandTx.ts:40-73`](../../../packages/system-worker/src/AggregateVersionRepo/utils/readAggregateCommandTx.ts#L40-L73) — checks contiguous progress and samples one finalization time inside materialization.
- [`makeEvaluatedAggregateCommand.ts:24-43`](../../../packages/system-worker/src/AggregateVersionRepo/utils/makeEvaluatedAggregateCommand.ts#L24-L43) — assembles the result and timestamp into the one complete evaluated command.
- [`prepareEvaluatedCommandForReplay.ts:45-73`](../../../packages/system-worker/src/aggregateProjection/applyEvaluatedCommands/prepareEvaluatedCommandForReplay.ts#L45-L73) — binds model mutations using the parent's outcome.finalizedAt.

## Exact execution interpretation and logical time

The executing Aggregate release selects `executionContract`; the submitted `contractVersion` identifies historical source interpretation independently of the original `aggregateVersion`. Ordinary Actor commands must belong to the executing release's Actor exposure. Ordinary payloads adapt only through that public contract's authored lineage.

- [`resolveAggregateExecution.ts:30-55`](../../../packages/system-worker/src/AggregateVersionRepo/utils/resolveAggregateExecution.ts#L30-L55) — resolves the supported source declaration and historical Actor claims before selecting the receiving release contract.
- [`resolveAggregateExecution.ts:99-124`](../../../packages/system-worker/src/AggregateVersionRepo/utils/resolveAggregateExecution.ts#L99-L124) — enforces ordinary lineage and prepares its decoded invocation.

An ordinary continuation uses the same contract lineage as other commands.
The source executable can apply a down adapter for the receiving release.
Replay consumes the admitted payload and produces no additional provider requests.

Historical Actor claims and prepared invocation claims retain their separate guard scopes. A receiving release that lacks an ordinary contract, Actor exposure or supported ordinary version lineage retains `aggregate-contract-unsupported` with no operations and advances replay after validating source declaration, recorded authority, payload. Source validation never calls the provider request. Missing source declarations, incompatible command kinds, invalid input and broken adapters still abort without an outcome/checkpoint. A supported command's business Failure remains an evaluated outcome.

- [`resolveAggregateExecution.ts:54-114`](../../../packages/system-worker/src/AggregateVersionRepo/utils/resolveAggregateExecution.ts#L54-L114) — validates ordinary authority and input before returning the receiving release's support refusal.
- [`executeAggregateCommandTx.ts:88-132`](../../../packages/system-worker/src/AggregateVersionRepo/utils/executeAggregateCommandTx.ts#L88-L132) — retains validated ordinary support refusals during replay; unresolved invocation and infrastructure Causes escape.
- [`evaluateAggregateCommand.ts:25-61`](../../../packages/system-worker/src/AggregateVersionRepo/utils/evaluateAggregateCommand.ts#L25-L61) — runs owner policy with historical Actor claims, evaluates the prepared invocation against Actor-visible or canonical rows, then encodes the result before model application.

Original materialization samples one `finalizedAt` after authority/input/progress checks. The business savepoint freezes Effect wall Clock at that time across adapters, guards and programs; elapsed monotonic timing/sleep remain live. Replay uses retained source time, and restoration uses immutable evaluated output without reevaluation. Model writes, retained Success/Failure and later selected projection writes use that same time. Infrastructure rollback retains no outcome or progress. Query/authentication/external-request wall time remains live.

- [`readAggregateCommandTx.ts:73-80`](../../../packages/system-worker/src/AggregateVersionRepo/utils/readAggregateCommandTx.ts#L73-L80) — samples Effect Clock for originals or reuses the admitted command's retained finalization time during replay.
- [`withCommandEvaluationClock.ts:9-20`](../../../packages/core/src/contracts/withCommandEvaluationClock.ts#L9-L20) — replaces wall time while delegating monotonic timing and sleep to the live Clock.

## Retained history and documentation ownership

AggregateVersionRepo owns resources, one minimal materialization checkpoint and
complete pending evaluated commands. AggregateVersionChain validates publication,
awaits Archive durability for the complete offered page and commits its published
head. AggregateVersionRepo deletes its pending commands after that acknowledgement.
Actor and Agent fanout reads the Archive through the published head and advances
its own subscriber cursors. [Version Chain Archives](./VersionChainArchives.md)
governs Archive routing, rollover and retries.

- [`validateEvaluatedCommandPublication.ts:21-93`](../../../packages/system-worker/src/AggregateVersionChain/validateEvaluatedCommandPublication.ts#L21-L93) — validates operation payloads and the contiguous fresh suffix.
- [`AggregateVersionChain.ts:449-499`](../../../packages/system-worker/src/AggregateVersionChain/AggregateVersionChain.ts#L449-L499) — validates exact repeats, awaits Archive durability and advances the published head.

At the same Aggregate identity and position, equal `dispositionChainHash` establishes equal ordered command IDs and Success/Failure decisions through that prefix. It establishes no equality of results, operations, resource graphs or finalization timestamps. AggregateChain retains no such hash.

- [`aggregateDispositionChainHash.ts:24-44`](../../../packages/system-worker/src/aggregateDispositionChainHash/aggregateDispositionChainHash.ts#L24-L44) — hashes previous prefix, position, command ID and result tag.

[SelectedViews](./SelectedViews.md) owns projection/privacy/capture detail, [DeliveryAndRecovery](./DeliveryAndRecovery.md) owns outgoing request/command delivery and subscriber recovery, and [RepoLifecycle](./RepoLifecycle.md) owns activation and schema gating. The [pre-consolidation AggregateVersionRepo report](https://github.com/morgs32/zerospin/blob/79c1824b1a0353f770211851c0bfe1cc54d0ba46/packages/system-worker/src/AggregateVersionRepo/README.md) preserves its original status and proof limits. This migration does not close Plans 234 or 236.
