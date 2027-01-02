---
title: Selected views and session delivery
description: Trace evaluated commands through Actor projection, authorized resource paging and private outcome recovery.
order: 12
---

Suppose an order becomes visible to a shopper at `serviceIndex` 42. The
order itself may be unchanged. A command that changed a membership row
can change the result of the Actor's selection. The projection must compare
the selected rows before and after the committed batch to discover that difference.

## Who owns the view

The owner release Worker addresses an Actor VersionRepo by `systemId`,
the owner address and version, `actorName`, `actorVersion` and the full
verified identity. The Aggregate address includes `aggregateName` and
`aggregateId`. The Service address uses `serviceName`.

Alice’s two devices share one Repo for the same release and Actor.
Renewing credentials leaves that Repo unchanged. Bob has a separate Repo
even when both employees select the same rows. For example, `bindProjection`
might supply only `organization` and `department` to an exposed query.
The verified `employee` field still distinguishes the two identities.

The first Session socket or an independent Actor activation starts one
ordered subscription to the release’s VersionChain. A second
socket shares the subscription. Closing the last socket leaves a
membership-activated Actor current. When all demand ends,
the VersionChain drops its subscriber progress and the Actor
Repo retains its view and checkpoint for the next activation. A
one-off snapshot creates no continuing subscription.

The owner and Actor projections calculate [pending schedules](/handbook/actors-and-authorization#schedule-a-command-from-an-evaluation) from committed evaluations.

| Responsibility             | Aggregate                   | Service                   |
| -------------------------- | --------------------------- | ------------------------- |
| Publish evaluated commands | `AggregateVersionChain`     | `ServiceVersionChain`     |
| Materialize the Actor view | `AggregateActorVersionRepo` | `ServiceActorVersionRepo` |
| Own the Session socket     | `AggregateActorVersionRepo` | `ServiceActorVersionRepo` |

The owner release Worker hosts the Actor projection so it can run authored
queries and codecs in the same transaction as the row changes. The Repo
keeps the owner resources needed for selection, including rows hidden from
the user. Only selected resources and exposed fields cross the session
boundary.

## References in a partial view

A visible Entry can expose `folderId` while the Actor omits Folder entirely.
If the Actor exposes both models, its selections can still hide that folder.
A nested read of `folder` then returns `null` even when `folderId` is required.
The ID grants no access to the folder or its fields.

When a folder leaves the selection, the delta removes it from the view.
The Entry keeps its ID and `folderId`. Only the owner can determine whether
the folder was deleted. An authored check such as `db.findFirstOrThrow`
can require the row to be visible before a command proceeds.

## Enroll at the first checkpoint

On first activation, `makeActorEnrollment` imports pages from the same
owner release's VersionRepo. Each page commits staged changes and its
cursor together. Only the last page installs the resources and the inclusive
checkpoint. If that checkpoint is 41, the Actor VersionRepo resumes at 41
and the owner VersionChain sends evaluated commands starting at 42. The owner can have committed resources through 41 while
publication is still at 40. First enrollment can use 41 because the
import already includes its changes.

The Actor VersionRepo can serve a bounded read from its imported checkpoint.
When ongoing demand begins, `enrollActorFromImportedCheckpoint` sets the
start of the ordered subscription. An alarm resumes interrupted enrollment.
A conflicting first checkpoint or invalid imported resource leaves the
projection in a failed state.

## Page an Actor selection

The owner records which resources its commands changed. The Actor Repo
records which rows entered or left the selection and which exposed values
changed. For example, a new message can displace the oldest of the latest
100 messages without deleting it from the Aggregate.

Each Actor VersionRepo seeds the selected rows at enrollment. For each
batch it compares the selection before and after applying the ordered model
operations. It commits resources, the latest change per model and resource ID,
and the inclusive checkpoint together. A row leaving the selection gets a
tombstone. It stays in the index until that row re-enters and replaces it.
There is currently no pruning or expiry.

`readResourceChanges` with `{ afterIndex: null }` starts a fresh snapshot.
The first page captures the starting position. A partial index finds live
rows through that position without scanning older tombstones. The next range
includes **all** later changes, including a deletion of a row already staged.
An incremental read starts after the confirmed position and includes
tombstones from the start.

Pages advance in `(lastIndex, modelName, resourceId)` order within the
authorized view. If a row changes between reads, its key moves forward.
Replace the earlier staged value, or remove it on deletion. Deleting an
absent row is harmless. Only the final page supplies the checkpoint and
`dispositionChainHash`, even when that page is empty. A busy view can take
more pages to catch up because the Repo keeps accepting changes.

Pass `{ cursor }` to continue each partial page. Pages target up to 64 rows
and 1 MiB, including the cursor or final checkpoint. Service recovery returns
an indivisible larger row by itself. Aggregate recovery reports
`projection-resource-too-large` when a single row cannot fit.

Keep the final page’s `view` with the checkpoint. To resume, pass its
`aggregateIndex` or `serviceIndex` as `afterIndex` alongside
`dispositionChainHash` and `view`. The Repo checks access again before returning the page. Two Sessions can
share a release checkpoint while exposing different models. For example,
a Session that adds repositories to an organization-only view needs a
fresh snapshot to receive existing repositories. An incremental read
would miss any repository that had stayed unchanged since that checkpoint.

## Follow command 42

1. **Deliver the evaluated command.** The owner VersionChain sends a page
   to the projection's bound subscriber. The Repo validates each command,
   skips committed positions and verifies the next index and
   `dispositionChainHash`.
2. **Commit the projection.** The Repo applies recorded model operations
   in order at `outcome.finalizedAt`. It skips outgoing commands and external
   operations without renumbering the rest. In one page transaction it saves
   the changed resources and the checkpoint. The subscriber reply lets the
   owner VersionChain advance this projection's acknowledgement.
3. **Deliver selected changes.** `AggregateActorVersionRepo` sends the net
   range to authorized live sockets after the commit. It derives private
   resolutions directly from the evaluated batch. `ServiceActorVersionRepo`
   announces its committed checkpoint. `ServiceNode` uses the same resource
   and outcome reads for recovery and subsequent updates.

A hooked Service Actor applies owner operations, checks local authorization
and runs `onEvaluatedCommand` for each authorized evaluation, including
failures. The Session sees the net change at the end of the batch. When a
row enters and leaves in one commit, the Session can advance with an empty
resource page while both original outcomes remain recoverable.

## Recover a private result

For Aggregate Sessions, `AggregateVersionChain.readPushResolutions`
reads this Node's original results from the Archives through the
requested checkpoint. It checks the originating release, full verified
Actor identity, Session and Node binding. The result includes the original
execution outcome even when the command changed no selected rows.
Replayed and direct commands do not resolve a Node push.

`ServiceVersionChain.readPushResolutions` uses the same ownership boundary.
It looks up the attached Node's push indexes in `ServiceVersionArchive` and
checks the verified identity, Actor, Session lock and originating release
before returning outcomes. The published head bounds the read. Power loss,
reconnect and an unchanged selection can all leave a confirmed view missing
an outcome that the Node can retrieve independently.

## Capture a snapshot

The Session API checks [current Actor access](/handbook/actors-and-authorization#open-and-resume-a-protected-session)
before and after snapshot capture. Without a Node, an Actor that selects only owner models can read its
resources and checkpoint directly from the addressed VersionRepo. An Actor
with `onEvaluatedCommand` reads from its own projection so its authored
activity is included. A Node-less snapshot has zero private progress and
does not enroll the Actor in a continuing feed.

With a registered Aggregate Node, `AggregateActorVersionRepo` can catch up
for the read and capture the selected resources and checkpoint together.
The snapshot binds private progress to that checkpoint using the
originating Node's recorded push results.

`ServiceProjection.captureSnapshot` reads one coherent selection and exact
checkpoint. A hooked Service Actor can catch up for this one-off read. The
connected Node recovers its own original outcomes separately.

## Join live delivery without losing an update

### Aggregate Sessions

1. `SystemRepo.forwardSessionSocket` forwards the upgrade after
   `SystemRepo` spends the single-use ticket. It strips caller-supplied
   Zerospin routing headers and forwards the stored admission.
   `AggregateReleaseWorker` resolves the local
   `AggregateActorVersionRepo` for that admission. The Repo owns the
   WebSocket and its attachment through hibernation.
2. The Node sends `resume` with its ID. The Repo checks the producer
   binding and exact Session lock. The Node supplies its installed
   checkpoint on its resource request, or requests a fresh selection. The final page fixes the recovery checkpoint.
   The Node recovers its original push results through that checkpoint
   independently of resource changes.
3. The Repo rechecks current access and the same attachment before live
   delivery. It sends the net selected changes for an ordered range
   with the starting and ending checkpoint hashes. It takes private
   resolutions from the same evaluated batch, including a failed
   execution that changed no rows, and sends them only to the bound
   Session and Node.
4. A missed patch or a gap sends the Node back to its installed
   checkpoint. Recovering from that position includes changes committed
   during catch-up, even when no later command runs.

### Service Sessions

1. `SystemRepo.forwardSessionSocket` spends the single-use ticket and
   forwards its stored admission to `ServiceReleaseWorker`. The release
   Worker forwards the WebSocket upgrade to the addressed
   `ServiceActorVersionRepo`. The Repo owns the socket and its attachment
   through hibernation.
2. On resume the Repo verifies the Node binding and announces the current
   committed `serviceIndex` and `dispositionChainHash`. It rechecks current
   access, the attachment and the Session declaration around both recovery
   reads. A production Service Node can bind on its first push.
3. After a projection commit the Repo compares each socket's last announced
   checkpoint with its committed head. A recovery alarm repeats this check
   after interruption. A notification prompts a read and does not advance
   the Node's durable checkpoint.
4. `ServiceNode` stages resource pages through the final checkpoint, then
   reads its own missing outcomes through that position. A Service view
   token binds paging to a committed checkpoint issued for the exact view.
   A stored intermediate or incompatible view needs a fresh snapshot.

## Install the confirmed view

`AggregateNode` applies a live range only when its exact installed base
matches, including the hash. A gap or overlap resumes paging from the
installed checkpoint. Both Nodes commit resource changes, the covering
checkpoint and private evidence together, then rebase pending originals once.

Within a delta, the order of `upserted` rows does not determine who owns
a unique value. For example, folder A can take folder B's label even if A
appears first. The Node and Session release changing unique keys before
writing the replacement rows. If two folders still claim the same unique
label, the transaction rolls back.

The Node's local subscription has its own order. Its initial snapshot
includes visible predictions. Subsequent `IActorDelta` values contain
complete `upserted` rows and `deleted` references for the net change.
One delivery can span several originals and finals. An empty delta can
still advance progress, allocate a command or deliver its resolution.
Other Sessions see the shared rows. Private command evidence goes only
to the originating Session or an attachment recovering an exact original.
A recovering attachment uses that evidence to reconcile the command. Only
the live Session that staged it reports a refusal, once. If that Session
has closed, the refusal stays in the Node's journal without a new notification.

If a subscriber falls behind, the Node can capture another local snapshot
from its current projection and retained command evidence. It needs no
additional local delta history or new Actor enrollment. See
[ordered installation and recovery](/handbook/sessions-and-synchronization#install-a-node-view-without-duplicating-optimism).
