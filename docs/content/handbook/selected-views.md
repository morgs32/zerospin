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

The System Worker routes an Actor Chain by `systemId`, the owner address,
`actorName` and the full verified `claims.identity`. An Aggregate address
includes `aggregateName` and `aggregateId`. A Service address uses
`serviceName`. The release Worker adds the owner version and `actorVersion`
to address an Actor VersionRepo. That pair also identifies a selected
history within the Actor Chain.

Alice’s two devices share one Repo for the same version pair. Renewing
credentials or changing policy claims leaves that Repo unchanged. Bob has
a separate Repo and Chain even when both employees select the same rows.
For example, `bindProjection` might supply only `organization` and
`department` to an exposed query. The verified `employee` field still
distinguishes the two identities.

A direct command can add an original to private Actor history without
enrolling a Session projection. Once enrolled, the owner VersionChain
continues to deliver evaluated commands to that identity’s Repo throughout
the active release, including while every device is offline. These deliveries
need no socket access checks.

The owner and Actor projections calculate [pending schedules](/handbook/actors-and-authorization#schedule-a-command-from-an-evaluation) from committed evaluations.

| Responsibility                            | Aggregate                   | Service                   |
| ----------------------------------------- | --------------------------- | ------------------------- |
| Publish evaluated commands                | `AggregateVersionChain`     | `ServiceVersionChain`     |
| Materialize the Actor view                | `AggregateActorVersionRepo` | `ServiceActorVersionRepo` |
| Retain selected history and serve sockets | `AggregateActorChain`       | `ServiceActorChain`       |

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

The Actor VersionRepo calls `initializeCheckpoint({ sourceKey, checkpoint })`
on its Actor Chain, then `enrollActorFromImportedCheckpoint` on the owner
VersionChain at that same boundary. Only then can a Session read the
snapshot. The import creates no exposed commands before or at the first
checkpoint and republishes no originals. An alarm
resumes interrupted work, including the final notification to waiting
sockets. A conflicting first checkpoint or invalid imported resource leaves
the projection in a failed state. On a later cold start, a ready Actor Repo
publishes pending output before catching up through a captured position.

## Page an Aggregate Actor selection

The owner records which resources its commands changed. The Actor Repo
records which rows entered or left the selection and which exposed values
changed. For example, a new message can displace the oldest of the latest
100 messages without deleting it from the Aggregate.

`AggregateActorVersionRepo` seeds the selected rows at enrollment. For each
batch it compares the selection before and after applying the ordered model
operations. It commits resources, the latest change per model and resource ID,
and the inclusive checkpoint together. A row leaving the selection gets a
tombstone. It stays in the index until that row re-enters.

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
   the changed resources, the checkpoint and one complete pending publication
   for each fresh position. The subscriber reply lets the owner VersionChain
   advance this projection's acknowledgement.
3. **Publish selected history.** The Actor VersionRepo drains
   `exposedCommandOutbox` by calling `appendExposedCommands` on
   `AggregateActorChain` or `ServiceActorChain` outside the transaction.
   The Actor Chain commits the fresh contiguous positions with their
   private resolutions. Its acknowledgement lets the projection delete
   those outbox rows. Live delivery follows the history commit.

A refusal or an unchanged selection still publishes a position with an
empty delta. The public record carries `id`, `commandName`, `delta`,
`aggregateIndex` or `serviceIndex`, and `dispositionChainHash`. The owner
VersionChain retains the complete evaluated command and its `outcome`.

A projection can hold 64 pending publications. When the next page would
fit an empty outbox but exceeds the remaining space, `receiveProjectionPage`
drains the committed prefix and retries once. The refused transaction leaves
resources and progress unchanged. A second refusal leaves retry to the source.

## Recover a private result

Only the originating release and Actor identity publish a private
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

`AggregateProjection.getSnapshot` and `ServiceProjection.captureSnapshot`
read the committed selected resources and checkpoint together. Suppose the
Repo captures 42 while publication is still at 41. It drains through 42 and
verifies the hash retained **at 42**, even if publication reaches 43 during
that call. The request carries the versioned Repo key so the Actor Chain
checks the correct history. The returned resources still describe 42. Snapshot capture does
not force another owner execution or catch-up.

For a Node, `getResolvedThrough` checks every private resolution through
that boundary against the Actor, Session and full verified identity. The pushes must
form a consecutive prefix from one, with no duplicates. That prefix gives
`resolvedThrough`. Without a Node, the addressed `AggregateVersionRepo` or
`ServiceVersionRepo` reads the selected resources and checkpoint directly.
This gives zero private progress and does not enroll an Actor feed.
The Session API checks [current Actor access](/handbook/actors-and-authorization#open-and-resume-a-protected-session)
before and after either snapshot.
The first imported checkpoint is shared across devices. An earlier public
cursor fails even when the second device has a new producer ID.

## Join live delivery without losing an update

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
4. A live connection tracks `deliveredThrough` and, while a reader
   subscribes to [private history](/handbook/sessions-and-synchronization#read-private-command-history),
   `historyDeliveredThrough`. The Chain freezes a bounded batch from either
   or both streams. One call to the addressed release's `checkSessionAccess`
   covers that batch. Before sending, the Chain checks the same socket,
   attachment, lock, subscription and cursors again. A later batch needs
   its own check.

The Chain acknowledges producers once their rows are durable. A slow
access check or failed send affects only that connection. After hibernation
the alarm compares surviving attachments with retained history. Closing a
socket discards its progress. A reconnect starts from what the Node applied,
which can be earlier than what the previous socket sent.

## From selected history to a Session

The Actor Chain sends selected commands to AggregateNode or
ServiceNode. Each call to `receiveCommand` retains the batch, applies only
fresh selected changes and advances the checkpoint in one transaction.
An older final can fill a private gap without applying its rows again or
rewinding the checkpoint. The Node then reconciles outstanding predictions
once for the whole batch.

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
has closed, the refusal stays in command history without a new notification.

If a subscriber falls behind, the Node can capture another local snapshot
from its current projection and retained command evidence. It needs no
additional local delta history or new Actor enrollment. See
[ordered installation and recovery](/handbook/sessions-and-synchronization#install-a-node-view-without-duplicating-optimism).
