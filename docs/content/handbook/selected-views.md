---
title: Selected views and session delivery
description: Trace an evaluated command through projection, publication, snapshot capture and the handoff from replay to a live socket.
order: 12
---

Suppose an order becomes visible to a shopper at `serviceIndex` 42. The
order itself may be unchanged. A command that changed a membership row
can change the result of the Actor's selection. The projection must compare
the selected rows before and after the command to discover that difference.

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

The first Aggregate Session socket or an independent Actor activation
starts one ordered subscription to `AggregateVersionChain`. A second
socket shares the subscription. Closing the last socket leaves a
membership-activated Actor current. When all demand ends,
`AggregateVersionChain` drops its subscriber progress and the Actor
Repo retains its view and checkpoint for the next activation. A
one-off snapshot creates no continuing subscription.

The owner and Actor projections calculate [pending schedules](/handbook/actors-and-authorization#schedule-a-command-from-an-evaluation) from committed evaluations.

| Responsibility             | Aggregate                   | Service                   |
| -------------------------- | --------------------------- | ------------------------- |
| Publish evaluated commands | `AggregateVersionChain`     | `ServiceVersionChain`     |
| Materialize the Actor view | `AggregateActorVersionRepo` | `ServiceActorVersionRepo` |
| Own the Session socket     | `AggregateActorVersionRepo` | `ServiceActorChain`       |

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
checkpoint. If that checkpoint is 41, the Actor Chain can resume at
41 and the owner VersionChain owes the projection evaluated commands
starting at 42. The owner can have committed resources through 41 while
publication is still at 40. First enrollment can use 41 because the
import already includes its changes.

`AggregateActorVersionRepo` can serve a bounded read from its imported
checkpoint. If a socket or independent activation needs ongoing updates,
the Repo calls `enrollActorFromImportedCheckpoint` with its committed
checkpoint. After an idle interval it uses the last applied checkpoint.
The subscription continues in order from the next position.

`ServiceActorVersionRepo` calls `initializeCheckpoint` on
`ServiceActorChain`, then `enrollActorFromImportedCheckpoint` on
`ServiceVersionChain` at the same boundary. An alarm resumes
interrupted enrollment and the final readiness notification. A conflicting
first checkpoint or invalid imported resource leaves the projection in a
failed state.

## Page an Aggregate Actor selection

The owner records which resources its commands changed. The Actor Repo
records which rows entered or left the selection and which exposed values
changed. For example, a new message can displace the oldest of the latest
100 messages without deleting it from the Aggregate.

`AggregateActorVersionRepo` seeds the selected rows at enrollment. For each
batch it compares the selection before and after applying the ordered model
operations. It commits resources, the latest change per model and resource ID,
and the inclusive checkpoint together. A row leaving the selection gets a
tombstone. It stays in the index until that row re-enters and replaces it.
There is currently no pruning or expiry.

`readResourceChanges(admission, { afterIndex: null })` starts a fresh snapshot.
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

Pass `{ cursor }` to continue each partial page. Pages carry up to 64 rows
and 1 MiB, including the cursor or final checkpoint. A single row that
cannot fit fails the read with `projection-resource-too-large`.

Keep the final page’s `view` with the checkpoint. To resume, pass its
`aggregateIndex` as `afterIndex` alongside `dispositionChainHash` and
`view`. The Repo checks access again before returning the page. Two Sessions can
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
   saves a pending publication for each fresh position in the same
   transaction, then drains `exposedCommandOutbox` to `ServiceActorChain`.
   The Actor Chain's durable acknowledgement lets the projection delete
   those outbox rows.

A failed execution or an unchanged selection can still advance the view
with an empty delta. The owner VersionChain retains the complete
evaluated command and its `outcome`.

A Service projection can hold 64 pending publications. When the next page would
fit an empty outbox but exceeds the remaining space, `receiveProjectionPage`
drains the committed prefix and retries once. The refused transaction leaves
resources and progress unchanged. A second refusal leaves retry to the source.

## Recover a private result

For Aggregate Sessions, `AggregateVersionChain.readPushResolutions`
reads this Node's original results from the Archives through the
requested checkpoint. It checks the originating release, full verified
Actor identity, Session and Node binding. The result includes the original
execution outcome even when the command changed no selected rows.
Replayed and direct commands do not resolve a Node push.

### Service results

Only the originating Service release and Actor identity publish a private
`commandResolution` for a Session command. Direct commands and replay
on another release publish no resolution.
Delivery checks the full verified identity, Session name and Node ID before
returning the push index or failure. Two employees who share rows keep
separate results. Renewing policy claims preserves the same identity’s
private progress.

The first insert fixes the public record and the presence or absence of
the private resolution. If the reply is lost, the Repo retries the same
frozen publication without running a new selection query. The Actor Chain
checks covered positions against retained rows, including archived rows.
It acknowledges an exact retry and rejects a contradiction.

An Actor Archive stores both parts together. Physical append checks repeated
pairs for equality. Only an Archive acknowledgement permits removal of the
local copies. A read captures the local suffix and archived ranges before
awaiting remote pages so that relocation cannot skip or count a position
twice. Fixed history remains readable after release removal, while new
connections still need current authority.

## Capture a snapshot

The Session API checks [current Actor access](/handbook/actors-and-authorization#open-and-resume-a-protected-session)
before and after snapshot capture. Without a Node, an Actor that selects only owner models can read its
resources and checkpoint directly from the addressed VersionRepo. An Actor
with `onEvaluatedCommand` reads from its own projection so its authored
activity is included. A Node-less snapshot has zero private progress and
creates no continuing Actor demand.

With a registered Aggregate Node, `AggregateActorVersionRepo` can catch up
for the read and capture the selected resources and checkpoint together.
The snapshot binds private progress to that checkpoint using the
originating Node's recorded push results.

`ServiceProjection.captureSnapshot` reads the selected resources and
checkpoint together. Suppose the Repo captures 42 while publication is
still at 41. It drains through 42 and verifies the hash retained at 42,
even if publication reaches 43 during the call. `getResolvedThrough`
checks this Node's private Service resolutions through the same boundary.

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

1. The authorized session requests a single-use WebSocket ticket.
   `SystemRepo` spends a matching ticket before forwarding the upgrade to
   the Actor Chain. It strips caller-supplied Zerospin headers and
   derives the destination and verified identity from the stored admission.
   A failed downstream upgrade requires a fresh ticket. The Chain retains
   the exact model names and contract versions validated by the release
   for this Session. The connection lock binds them to both versions.
   A first browser ticket can precede Node registration. On resume the Chain
   checks any Node ID bound to the ticket and verifies any existing producer
   binding. A production Service Node can bind on its first push.
2. On resume the Chain verifies the Node, checkpoint hash and private
   `outcomeIndex`. It captures one exposed head. If the Node has applied
   resource changes through 42 but missed its own earlier push result,
   the Chain sends that result with an empty delta. It then replays any
   later changes through the captured head in bounded pages.
3. Each replay page requires current access. The Chain rechecks access
   before going live even when replay was empty. Once the recovery alarm
   is armed, the Chain rechecks the attachment, sends `replay-complete` and marks the connection
   live in one synchronous turn.
   If the captured head was 42 and command 43 arrived during replay, the
   completion still names 42. The first live flush picks up 43.
4. A live connection tracks `deliveredThrough`. `ServiceActorChain`
   freezes a bounded selected batch and checks current access. Before
   sending it checks the same socket, attachment, lock and cursor.
   The originating Node's private resolution carries the complete
   original outcome.

The Chain acknowledges producers once their rows are durable. A slow
access check or failed send affects only that connection. After hibernation
the alarm compares surviving attachments with retained history. Closing a
socket discards its progress. A reconnect starts from what the Node applied,
which can be earlier than what the previous socket sent.

## From selected history to a Session

`AggregateNode` applies a live range only when its exact installed base
matches, including the hash. A gap or overlap resumes paging from the
installed checkpoint. It commits recovered rows and private evidence
together, then rebases pending originals once. `ServiceNode` continues
to apply selected command delivery in order with its private results.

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
