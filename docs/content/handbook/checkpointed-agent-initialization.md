---
title: Checkpointed Agent initialization
description: Follow an Agent from its first committed snapshot through scheduling, command delivery and replacement.
order: 11
---

**Checkpointed Agent initialization** gives a fresh backend Agent a starting view of its owner’s resources. The checkpoint on the final resource page marks the last evaluated command included in that view. Live delivery to the projection starts with the next evaluated command.

An [Agent release](/handbook/releases-and-systems#register-agents) binds
one exact Aggregate or Service release. Each [command schedule](/reference/sdk#agent-command-schedules)
grants one claims-free Agent-only contract. The Agent computes deadlines
from committed owner rows. Only the owner executes the contract.

## When an Agent starts

Suppose Shopping adds a rewards Agent to its user Aggregate. Deployment covers every registered user, including users who have never had a rewards Agent. A user registered later gets the selected Agent automatically. Redeploying an unchanged Agent preserves its checkpoint and pending occurrences.

When Shopping replaces `rewards@1` with `rewards@2`, each user's Agent
switches independently.

1. `SystemRepo` records the required installations with the selected catalog.
   `initializeAgentNodes` asks each Node to initialize the new version.
2. `AgentNodeRepo.finishInstallation` waits for the projection to finish
   enrollment and calls `getNodeSnapshot`. The Node commits projected rows,
   the verified checkpoint and derived deadlines together.
3. The Node calls `nodeFanout.subscribe` on its Agent VersionChain at that
   checkpoint. It rechecks selection before calling
   `AggregateChain.activateAgentVersion`. A Service uses
   `ServiceChain.activateAgentVersion`.
4. The Chain switches the producer. Until this commit, a valid version 1
   push already in flight can use its retained grant even when the new
   deployment omits version 1. After the switch even a version 1 retry
   fails. The Node records `ready` after the reply.

Deployment waits for every affected AggregateChain to acknowledge activation, even when the snapshot is empty. A Service Agent follows the same rule with one ServiceChain. If `dueAt` throws during initialization, fix the cause and explicitly retry development startup or deployment. Ordinary alarms leave that failure paused.

## Where live delivery starts

Suppose the evaluated command at Aggregate index 121 marks a purchase paid while a user’s rewards projection is importing resources. The final page carries an inclusive checkpoint with the index (`caughtUpThrough`) and its `dispositionChainHash`. The projection installs the imported resources and checkpoint together. AgentWorker then initializes the Agent VersionChain and enrolls delivery on the owner VersionChain from that position. The [projection](/handbook/selected-views) computes later changes from evaluated commands.

| Final page covers | What the rewards projection receives                                                                                                 |
| ----------------- | ------------------------------------------------------------------------------------------------------------------------------------ |
| Through 120       | Evaluated command 121 arrives through the subscription, even if the owner published it before enrollment finished.                   |
| Through 121       | The paid purchase is part of the initial view. Delivery begins at 122. The import produces no separate “became paid” change for 121. |

The Agent Node then installs projected resources from the ready projection. Its own snapshot checkpoint determines which projected changes it receives next. If that snapshot already includes the paid purchase, the Node starts with it in view. Otherwise the Agent VersionChain pushes the change, even if it was published during installation.

An interrupted subscription or activation keeps deployment pending. The Node retries from its committed checkpoint, including for an empty snapshot. Delivery that reaches the Node before activation completes remains unacknowledged for retry. Once ready, the Node keeps its subscription across restarts.

## Keep deadlines in sync

Each schedule calculates `dueAt({ row })` from one committed resource.
Schedules for the same model version share one projected row per ID.
The Agent stores the union of their fields. Each callback receives only
its own fields and `id`. A projected reference such as `purchaseId` keeps
its value even when the Agent has no corresponding purchase row.

The initial import keeps rows whose deadline is `null`. For example,
when only `expiresAt` changes, the reservation schedule can still read
the earlier `status` and `purchaseId`. If changes to another model affect
eligibility, an owner command must update the scheduled row.

The Agent VersionChain sends a page of projected changes to
`AgentNodeRepo.receive`. Each new position must immediately follow the
local head. A duplicate at the head must match its `dispositionChainHash`.
If an acknowledgement is lost, the Chain can resend the committed prefix.

For each evaluated command, `AgentNodeRepo` receives the final row changes
and commits them with the deadlines and checkpoint (`aggregateIndex` or
`serviceIndex` and `dispositionChainHash`) in one transaction. A command
with no relevant changes advances only the checkpoint. A failed commit
leaves all three at the preceding position.

The Agent compares the final timestamp with the stored deadline for
each command name and resource ID.

| Change                                  | Effect                                  |
| --------------------------------------- | --------------------------------------- |
| A different timestamp or a new deadline | Schedule a new occurrence.              |
| Removal or `null`                       | Cancel any unconsumed occurrence.       |
| Same timestamp                          | Preserve its pending or consumed state. |

A return from `null` to a previously consumed timestamp in a later command
schedules a new occurrence. A temporary change within a single command
cannot rearm a deadline if the final value stays the same. A frozen
delivery keeps its original payload and position through either change.

## From a deadline to a command

1. `enqueueScheduledCommands()` reads the committed schedule and rechecks
   the installation. One transaction consumes the occurrence matching the
   command name, resource ID and timestamp and queues the frozen command at
   the next `pushIndex`. The payload `{ resourceId, dueAt }` preserves the
   original timestamp even when the alarm fires late.
2. The Agent submits the command in producer order to
   `AggregateChain.admitFromAggregateAgentNode` or
   `ServiceChain.admitFromServiceAgentNode`. An uncertain reply requires the
   same command and `pushIndex` on retry. A new occurrence gets its own
   position even if its payload matches an earlier one.
3. A matching `agentVersion` and covering `acknowledgedPushIndex` allow the
   Agent to clear the delivery. [Admission](/handbook/command-lifecycle#admit-an-agent-command)
   leaves the projected row unchanged. The Agent receives no execution
   callback. Its projection changes when the owner publishes evaluated work.

## When a deadline races a change

If a cancellation reaches the Agent before it consumes a deadline, the command
is never queued. If the Agent consumes first, a later cancellation leaves the
frozen delivery intact. The owner can already have committed a change that the
Agent has yet to receive. For example, a reservation could have been purchased
or extended before the expiry command executes. The owner contract must
check that the reservation still exists, is uncommitted and is due at the
original `payload.dueAt` before releasing it.

## Keep obligations through replacement

Changing `dueAt` requires a higher Agent version. Replacement discards the
previous installation’s local work. Keep any lasting obligation and its
completion state in the owner’s models so a fresh projection can calculate
the right deadline and the contract can prevent a repeated action.

On removal, `SystemRepo` asks each affected Chain to retire the last selected
version. This also blocks a delayed activation of that version, even if the
old Node has yet to wake and stop. After replacement or retirement,
`SystemRepo` retries cleanup of the former owner VersionChain subscription
until it acknowledges. The owner VersionChain records retirement when it
deletes the subscriber, preventing a late import from recreating it. This
cleanup can continue after deployment.
