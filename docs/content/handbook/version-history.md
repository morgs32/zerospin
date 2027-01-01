---
title: Version history
description: Learn how releases replay commands, inherit resources, publish evaluated history and recover interrupted delivery.
order: 14
---

## One order, several evaluations

An [admitted application command](/handbook/command-lifecycle) keeps its original release and identity. Each receiving release can evaluate it differently. For example, a new release can accept a move that an older release lacks the contract to interpret. A replay refusal in the older release cannot change the original result.

| Owner                                                | What it keeps                                                                      | What moves forward                                       |
| ---------------------------------------------------- | ---------------------------------------------------------------------------------- | -------------------------------------------------------- |
| `AggregateChain` or `ServiceChain`                   | Producer checkpoints, pending work and the recent admitted commands                | Admission, original finalization and compaction          |
| `AggregateVersionRepo` or `ServiceVersionRepo`       | One release’s resources, change index, materialization head and pending deliveries | Model changes and pending output commit together locally |
| `AggregateVersionChain` or `ServiceVersionChain`     | Published head, Archive directory, inherited boundary and subscriber positions     | Each subscriber acknowledges its own progress            |
| `AggregateVersionArchive` or `ServiceVersionArchive` | Complete evaluated commands for a physical range                                   | An exact retry can verify a previously written position  |

The materialization head pairs the last applied position with `dispositionChainHash`.
The hash input is `[previousHash, index, commandId, disposition]`, where
`disposition` is `outcome._tag`. This identifies a release’s sequence of
successes and failures. On publication, comparing complete evaluated commands
also catches disagreements in payloads, finalization times and operations.

## Start a release

`branchFrom` and `rebuildFrom` name an earlier registered release of the same owner. A branch requires the same model names and versions and the exact same set of subscription declarations. Each subscription must keep the publisher name and release version, Actor name and version, and exposed model projections. Use a rebuild to add, remove, re-add or repin a subscription, even when both pins expose identical models.

### Import resources with branchFrom

1. The Chain reserves the current compaction boundary in `pendingBranchFloor`. This keeps later input available while the child imports. Even a branch removed from ordinary delivery retains this reservation until acknowledgement.
2. The child VersionRepo asks the Chain for predecessor resource pages. If the predecessor stopped receiving ordinary pushes, it can still pull through the required floor. Each page reads current resources, deletions and the materialization head in one transaction. The cursor orders changes by `lastIndex`, model name and resource ID. If a row changes again during import, its newer position lets the child replace the staged copy.
3. Before returning the final page, the predecessor publishes through its checkpoint. `importBranchPage` saves staged values with the cursor. A command or a foreign key relationship can span pages. The child installs the resources together only when it receives the inclusive checkpoint on the final page. Even an empty page can carry that checkpoint.
4. `AggregateVersionChain.initializeBranchHistory` verifies the predecessor’s published position and hash before adopting the boundary. `ServiceVersionChain.initializeBranchHistory` verifies the same facts in Service history before calling `adoptBranchCheckpoint`. Reads through the checkpoint follow the predecessor. A checkpoint at Acme position 79 includes evaluation 79. The first local evaluation and Archive start at 80.
5. `acknowledgeAggregateBranch` or `acknowledgeServiceBranch` releases the reservation and records the inherited prefix. A lost acknowledgement can be repeated against the same checkpoint. Ordinary replay starts after it. Startup keeps the child from serving a partially imported view.

### Evaluate inputs with rebuildFrom

For an Aggregate instance, `AggregateChain` records the admitted position at enrollment. `initializeAggregatePredecessor` publishes any interrupted local work, waits for the named predecessor’s evaluated history through that fixed position, then replays and publishes each page. Later positions come from `AggregateChain`.

For a Service, `ServiceChain` records the admitted position when it enrolls a rebuild, including zero. On startup, `ServiceVersionRepo` waits for the named predecessor to publish through that position, then evaluates the bounded prefix through its replay subscriber. Startup publishes the resulting evaluations through the same position before completing. A retry reuses the recorded position and drains any pending publication from the committed prefix. Later positions arrive through ordinary replay. Compacted input can come from a covering published Service history.

An owner branch checkpoint includes its matching pending schedules. The successor inherits those deadlines and payloads for the inclusive prefix and runs its hook on later evaluations. Use `rebuildFrom` to reevaluate the prefix and compute new deadlines or payloads for work the root Chain has yet to admit.

## Replay a finalized command

`replayCommandsFanout` exposes only a contiguous finalized prefix. Startup calls `catchup()` through the first observed tip. An explicit index fixes the boundary instead. A release already past that position keeps its progress. Appends during catch-up cannot move the finish line.

- **Already committed.** Check the saved command against the input. A lost acknowledgement can cause the same page to arrive again.
- **Reconstructing this release.** Validate the predecessor hash and restore the saved model operations at `outcome.finalizedAt`. Republish the identical complete evaluated command. If an operation conflicts with stored rows, `restoreEvaluatedCommandTx` stops without advancing the checkpoint or changing retained history. Missing output for the original release is an error.
- **First evaluation on a parallel release.** Resolve source provenance and adapt the input to the receiving release. Run the receiving Actor guard, selected shared reads, contract guard, program and write checks at the recorded logical time. Omit outgoing command and external operations before preparation, retaining the model operations’ original indexes. Stricter uniqueness on V2 can produce [`operation-unique-conflict`](/handbook/command-lifecycle#execute-the-oldest-pending-original) for a V1 success. V1 keeps its original `outcome` and the Session receives no second resolution. A valid but unsupported command can produce a [local refusal](/handbook/releases-and-systems#contract-support-refusals). Broken provenance or an unavailable adapter stops progress.

For a [subscription update](/handbook/system-runtime#recovery-and-replay), the Chain retains the private input, verified publisher pin and admission time. Each receiving VersionRepo evaluates the input at `admittedAt` under its own exact declaration. An absent or differently pinned subscription advances with zero operations. A matching subscription applies atomically. If application fails, that VersionRepo stays at the previous checkpoint. On restart a previously evaluated position restores the recorded operations and outcome. First evaluation on another release reads the same admitted input from history. Neither path queries the publisher for a replacement snapshot.

A rebuild can re-add an exact subscription and evaluate its existing history while another executable release keeps it active. After the last consumer stops, replay preserves the interval with no subscribed rows. An end at 60 clears its scope. An authored send at 70 sees no profile from that scope, and a fresh start at 80 supplies the next snapshot. A repinned rebuild skips the old publisher’s updates from the beginning of history.

A receiving release can validate a direct trusted System command against the
grant and payload codec of the exact predecessor it retains. It evaluates the
command at the recorded logical time.

For an Actor command, `AggregateVersionRepo` and `ServiceVersionRepo` use the original admitted identity and execution-time access decision. Replay reads no live membership. A validated `ActorAccessDenied` remains a denial with zero operations and bypasses adaptation and evaluation. An authorized command uses the receiving Actor’s versions of the recorded facts and can get a new guard result. Each release records its own evaluation at the same position. Later releases still derive authority from the original.

In the Team Chatroom profile fixture, the Organization starts with an empty profile snapshot at 40. The delta at 41 adds Alice’s profile. At 42, Jo can still read the conversation under the membership guard. Her authorized send looks up her own user ID, finds no local profile and returns `username-required` with zero writes. The composer keeps her draft and asks her to try again after propagation. The delta at 43 supplies her known username. A new authorized send at 44 succeeds after reading the local profile with `db.findFirst`. The message stores Jo’s user ID and body.

Each release sees the profile state available at the command’s position. A release pinned to a different Users release can still record `username-required` at 44. A same-pin rebuild can replay the profile delta at 43 and succeed at 44. Jo’s original result stays attached to the original send.

A private continuation is itself an admitted command. At its own position,
the receiving release reads the frozen `{ payload, outcome }` and evaluates
its local program with the child's admitted `commandId` against its own models. Withdrawing the operation removes
fresh invocation and retains the implementation for replay. The continuation
uses the original destination's result even if another destination release
disagrees. Replay never dispatches the parent operation or calls the provider
to recreate the input. Reconstruction uses the continuation's recorded writes
and `outcome` like any other evaluated command.

For Actor commands, replay uses the receiving release's version of the
originating Actor. A [withdrawn grant](/handbook/versioning-and-deployment#withdraw-an-actor-grant)
keeps its guard, selections and identity bindings for supported commands,
even after Session exposure ends. An extension runs when the source also
declared one and the receiving extension belongs to the selected contract
version. When the release explicitly ends support, a valid authorized command
records `aggregate-contract-unsupported` or `service-contract-unsupported`
with zero operations and advances the checkpoint. A rebuild can omit rows
that a branch inherited through its inclusive checkpoint. A retained System
command uses its original complete payload and an implementation supported
by the receiving release.

### Adapt historical Actor commands

Actor versions evolve independently of contract versions. Even with an unchanged contract version, the receiving Actor may need to adapt the original identity and private access independently. The source release verifies its exact original grant, decision, facts and protected payload. The newer declaration supplies reverse conversions to an older receiving release. A newer receiving release applies forward conversions from its own lineage. Each hop validates all known values, including when another field is unavailable. See [Actor and contract adapters](/reference/sdk#historical-adapters).

For example, Team V1 recorded a member’s account ID. In V2 the Actor maps that ID to `identity.userId`. The payload adapter independently derives `senderUserId` from the original verified account ID. A System message keeps its supplied sender. For an authenticated message the receiving release compares the protected sender with the adapted identity before the Actor guard runs. A known protected-field disagreement stops materialization even when another field is unavailable. Invalid source evidence, a missing adapter and a thrown or invalid adapter result also stop materialization at the previous checkpoint. The admitted payload and verified facts stay unchanged.

A fact such as an organization ID may never have been recorded. If an adapter returns `Unrecorded` for that field, a personal preference can still replay. Reading the field in an Actor guard, requiring it for a protected binding or binding it for a selected read or mutation makes that command unsupported. The VersionRepo rolls back the business savepoint, retains the family’s unsupported outcome with zero operations and advances the checkpoint. Declaring a selection alone does not consume its inputs. A valid explicit down-adapter refusal also records a release-local unsupported outcome and advances the checkpoint.

## Publish and archive

The VersionRepo keeps each pending page until its VersionChain acknowledges publication. The VersionChain compares old positions for exact equality and requires a contiguous new suffix.

**Aggregate publication** goes directly to `AggregateVersionArchive`. Each Archive commits evaluated commands and the `nodePushes` lookup in one transaction. Only original Session pushes on the addressed release get a lookup entry. Each entry maps `(nodeId, pushIndex)` to the command’s `aggregateIndex`. The complete `outcome` stays on the evaluated command.

`AggregateVersionChain.appendEvaluatedCommands` validates the page and waits for each Archive acknowledgement. It then commits the published head and the `nodePushArchives` directory in one transaction with recovery armed. The directory records each Node’s first and last push index in each Archive, using the actual boundaries after rollover. A crash can leave durable rows above the published head. Readers cannot see them until a successful retry advances the head.

For example, suppose a phone has applied results through push 50. `readPushResolutions` uses the phone’s producer binding to look up pushes 51–52 in one Archive and 53–55 in another. If the requested Aggregate checkpoint falls between pushes 54 and 55, the read stops at 54. A failed push can supply a result even when the [Actor selection](/handbook/selected-views) stayed the same. Direct submissions and evaluations inherited or replayed on another release cannot resolve the phone’s pushes.

Each page reads at most 64 evaluations from one candidate Archive. The Archive budgets 1 MiB for evaluations and returns an oversized first evaluation on its own so recovery can advance. Resume after the last applied push while `hasMore` is true. Always compare the returned `through` with the requested checkpoint. If publication is behind, a page with no more published results still leaves the rest of the requested range unconfirmed.

**Service publication** goes directly to `ServiceVersionArchive`. `ServiceVersionChain.appendEvaluatedCommands` validates the whole page, waits for every Archive write, then commits its published head with recovery armed. `ServiceVersionRepo` keeps the page pending until that acknowledgement. If the reply is lost, it retries the same commands without re-executing them. Actor delivery uses its own cursors and never read beyond the published head.

Each Archive range starts at a recorded owner index. A definite capacity refusal with a valid durable end position permits the VersionChain to record the successor route and retry the remaining range. A lost reply cannot establish a new route. A read stops at the inclusive inherited checkpoint, the Archive range end, the requested maximum or the published head, whichever applies first. It resumes from the last returned position.

## Compact admitted input

Replay acknowledgement is evidence of published coverage. `AggregateVersionRepo` drains pending publication through the page before acknowledging replay. `ServiceVersionRepo` drains through the last pushed position before replying to the source. A local catch-up cursor by itself cannot authorize deletion.

The Chain deletes only a finalized prefix covered by all outstanding replay obligations **and** a durable publication. A rebuild’s reserved prefix can satisfy its replay obligation without proving publication. `compactServiceHistory` requires publication by a listed release. A pending branch can hold the boundary even after ordinary delivery stops.

In `AggregateChain`, the `commandProgress` row tracks the admitted, finalized and compacted positions. `ServiceChain` uses `admissionPosition` and `finalizedPosition`. Each compaction transaction advances `compactedThroughIndex` with deletion. At or below that boundary, a covering VersionChain supplies the admitted input. For a subscription update, the Chain drops the publishing release’s evaluation and retains the private input with its original position and admission time. For a command addressed to one release, the covering history identifies that release. If another release published the row, the Chain reads the original evaluation from the admitted release’s VersionChain or pending publication outbox and checks the input and finalization time. Missing original evidence stops the read. Replay pages omit release-specific operations and the disposition hash. Later input remains in the Chain. At 64 uncompacted positions, new admissions encounter retryable backpressure. Producer checkpoints and outstanding deliveries survive compaction.

## Recover delivery

The Aggregate Actor view has no separate evaluation archive.
`AggregateVersionChain` publishes evaluated commands and the Node-to-Archive
directory together, so private push recovery sees only published evaluations.
Selection paging uses the Actor's permanent change index, including tombstones.
The Service Actor keeps its selected publication path and private resolutions.

A dedicated outbox keeps its payload until acknowledgement. Fanout reads retained history and advances one subscriber cursor per successful page. The page’s reported tip can be ahead of the last row delivered. A subscriber joining live delivery catches up, rereads committed progress, then enrolls that position. Retained history covers the interval between those calls.

`commitWithRecovery` arms the Repo’s single alarm before committing new obligations. The scheduling permit also protects retirement of an idle alarm. An arm failure prevents the write. A rollback can leave a harmless extra alarm.

`makeDeliveryDrain` lets an explicit caller wait for one prefix while the Repo owns the attempt. Cancelling the wait leaves delivery running. A failed recipient keeps its cursor and sits out the current fanout pass while others progress. The alarm retries pending work after a short in-memory cooldown. After eviction, durable cursors and pending rows identify what to resume.
