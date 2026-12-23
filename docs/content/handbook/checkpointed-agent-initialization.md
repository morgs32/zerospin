---
title: Checkpointed Agent initialization
description: Follow an Agent from its first selected snapshot through wake scheduling, command delivery and replacement.
order: 11
---

**Checkpointed Agent initialization** gives a fresh backend Agent a starting view of its owner’s resources. The checkpoint on the final resource page marks the last evaluated command included in that view. Live delivery to the projection starts with the next evaluated command.

An [Agent release](/handbook/releases-and-systems#register-agents) binds
one exact Aggregate or Service release and grants specific claims-free
ordinary commands. AgentWorker runs the callbacks on the backend. The
Agent's projection and selected history include both versions in their
addresses. The Agent Node keeps a stable address for the Agent name within
one Service or one Aggregate instance so that it can recognize a replacement.

## When an Agent starts

Suppose Shopping adds a rewards Agent to its user Aggregate. Deployment covers every registered user, including users who have never had a rewards Agent. A user registered later gets the selected Agent automatically. Redeploying an unchanged Agent preserves its checkpoint and pending wakes.

When Shopping replaces `rewards@1` with `rewards@2`, each user's Agent
switches independently.

1. `SystemRepo` records the required installations with the selected catalog.
   `initializeAgentNodes` asks each Node to initialize the new version.
2. `AgentNodeRepo.finishInstallation` waits for the projection to finish
   enrollment and calls `getNodeSnapshot`. The Node commits selected rows,
   the verified checkpoint and derived wakes together.
3. The Node calls `nodeFanout.subscribe` on its Agent VersionChain at that
   checkpoint. It rechecks selection before calling
   `AggregateChain.activateAgentVersion`. A Service uses
   `ServiceChain.activateAgentVersion`.
4. The Chain switches the producer. Until this commit, a valid version 1
   push already in flight can use its retained grant even when the new
   deployment omits version 1. After the switch even a version 1 retry
   fails. The Node records `ready` after the reply.

Deployment waits for every affected AggregateChain to acknowledge activation, even when the snapshot is empty. A Service Agent follows the same rule with one ServiceChain. If initialization records a wake-rule error, fix the cause and retry development startup or deployment. Ordinary alarms leave that failure paused.

## Where live delivery starts

Suppose the evaluated command at Aggregate index 121 marks a purchase paid while a user’s rewards projection is importing resources. The final page carries an inclusive checkpoint with the index (`caughtUpThrough`) and its `dispositionChainHash`. The projection installs the imported resources and checkpoint together. AgentWorker then initializes the Agent VersionChain and enrolls delivery on the owner VersionChain from that position. This import runs no wake callbacks. The [projection](/handbook/selected-views) computes later changes from evaluated commands.

| Final page covers | What the rewards projection receives                                                                                                 |
| ----------------- | ------------------------------------------------------------------------------------------------------------------------------------ |
| Through 120       | Evaluated command 121 arrives through the subscription, even if the owner published it before enrollment finished.                   |
| Through 121       | The paid purchase is part of the initial view. Delivery begins at 122. The import produces no separate “became paid” change for 121. |

The Agent Node then installs selected resources from the ready projection. Its own snapshot checkpoint determines which selected changes it receives next. If that snapshot already includes the paid purchase, the Node starts with it in view. Otherwise the Agent VersionChain pushes the change, even if it was published during installation.

An interrupted subscription or activation keeps deployment pending. The Node retries from its committed checkpoint, including for an empty snapshot. Delivery that reaches the Node before activation completes remains unacknowledged for retry. Once ready, the Node keeps its subscription across restarts.

## Keep deadlines in sync

The Agent VersionChain pushes a page of selected changes to
`AgentNodeRepo.receive`. Each fresh position must immediately follow the
local head. A duplicate at the head must match its `dispositionChainHash`.
The Node commits each delta, schedule changes and checkpoint together. A
failed reply leaves the Chain's acknowledgement behind, so a repeated page
can safely include already committed positions.

For each rule and resource, `wakeAt` reads confirmed selected rows. Changing
one purchase item can move the deadline for its parent purchase. The Node
compares calculated deadlines before and after the whole delta.

| Change                                  | Effect                                  |
| --------------------------------------- | --------------------------------------- |
| A different timestamp or a new deadline | Schedule that occurrence.               |
| Removal or `null`                       | Cancel the pending occurrence.          |
| Same timestamp                          | Preserve its pending or consumed state. |

A return from `null` to a previously consumed timestamp schedules a new
occurrence. Calculating from retained pending wakes alone would also
reschedule consumed deadlines after unrelated edits.

## From a wake to a command

1. The Node alarm reads due occurrences from the committed schedule.
   `runDueWakes` rechecks the installation. Inside one transaction,
   `consumeWake` deletes the exact rule, resource ID and time. If the
   deadline moved or disappeared, it skips the callback.
2. `runAgentWake` replays pending inputs in producer order over the confirmed
   rows. `onWake.program` can query that optimistic view. A successful
   `stageCommand` affects the next read or stage. A caught refusal leaves
   earlier successful stages intact. The granted contract must work without
   a canonical command ID during local evaluation.
3. If the program fails, its stages roll back before `onFailure` runs.
   An unhandled failure rolls back consumption too. On success the Node
   discards speculative row changes but commits consumption, the inputs for
   optimistic replay and the frozen command deliveries together.
4. The Node drains committed deliveries even after a later wake fails.
   `AggregateChain.admitFromAggregateAgentNode` or
   `ServiceChain.admitFromServiceAgentNode` assigns a canonical command ID
   on first admission. The owner release executes the command and handles
   any external work.

Admission and selected delivery can arrive in either order. A matching `agentVersion` and an
`acknowledgedPushIndex` covering the push allow the Node to delete the
outbox row. Only selected history from the same installation carrying that
`pushIndex` clears the prediction, even on refusal or an empty delta. An
interruption between these steps leaves the other step recoverable. A new
installation can reuse a push index, so a command from its predecessor
never carries that index into the new view.

## When a wake races a change

Suppose a reminder is already overdue in the snapshot. If the Node applies a cancellation first, the callback never runs. If the alarm runs first, the callback can stage a reminder even when the owner has already recorded the cancellation. The Node uses its committed view while delivery is delayed. A missing change can also delay discovery of a new deadline indefinitely.

For work that must be attempted, stage a command with the occurrence identity and expected deadline. Have the contract check both and decide whether to act at execution time. A successful callback consumes the occurrence even if it stages nothing. See [Agent wake rules](/reference/browser#agent-wake-rules).

## Keep obligations through replacement

Changing a callback requires a higher Agent version. A replacement discards
the previous Node's view, pending wakes, predictions and undelivered commands.
Put a required reminder's occurrence ID, due time and pending status in the
owner's models so the new Agent can derive the wake from its snapshot.

On removal, `SystemRepo` asks each affected Chain to retire the last selected
version. This also blocks a delayed activation of that version, even if the
old Node has yet to wake and stop. After replacement or retirement,
`SystemRepo` retries cleanup of the former owner VersionChain subscription
until it acknowledges. The owner VersionChain records retirement when it
deletes the subscriber, preventing a late import from recreating it. This
cleanup can continue after deployment.
