---
title: Checkpointed Agent initialization
description: Follow an Agent from its first owner import through scheduling, command delivery and replacement.
order: 11
---

**Checkpointed Agent initialization** gives a fresh backend Agent a starting view of its owner’s resources. The checkpoint on the final resource page marks the last evaluated command included in that view. Live delivery to the projection starts with the next evaluated command.

An [Agent release](/handbook/releases-and-systems#register-agents) binds
one exact Aggregate or Service release. Each [command schedule](/reference/sdk#agent-command-schedules)
grants one claims-free Agent-only contract. The Agent computes deadlines
from committed owner rows. Only the owner executes the contract.

## When an Agent starts

Suppose Shopping adds a rewards Agent to its user Aggregate. Deployment covers every registered user, including users who have never had a rewards Agent. A user registered later gets the selected Agent automatically. Redeploying an unchanged Agent preserves its checkpoint and pending occurrences.

Each named installation has one stable address. An `AggregateAgentRepo`
uses `(systemId, aggregateName, aggregateId, agentName)`. A `ServiceAgentRepo`
uses `(systemId, serviceName, agentName)`. Each stores the selected
`agentVersion` and its pinned `aggregateVersion` or `serviceVersion`.

When Shopping replaces `rewards@1` with `rewards@2`, each user's Agent
switches independently.

1. `SystemRepo` records the required installations with the selected catalog.
   `initializeAgentRepos` calls `initialize` at each stable address.
   When an `AggregateChain` starts, it skips installations already covered
   by that deployment. It starts Agents for later Aggregates in the background.
2. The AgentRepo calls `readPage(cursor)` on the pinned `AggregateVersionRepo`
   or `ServiceVersionRepo`. It stores each cursor with the projected fields
   read so far. Later pages can replace or delete previously read rows.
3. On the final page the Repo derives every initial deadline. It commits
   projected rows, deadlines and the inclusive checkpoint together, then
   calls `enrollAgentFromImportedCheckpoint` on the owner VersionChain.
4. The Repo rechecks the installation and calls
   `AggregateChain.activateAgentVersion` or `ServiceChain.activateAgentVersion`.
   Until the Chain commits that switch, a valid version 1 push already in
   flight can use its retained grant. After the switch even a version 1
   retry fails. The Repo enables scheduling when it records the activation
   acknowledgement.

## Recover a partial deployment

Deployment waits for every affected Chain to acknowledge activation, even
for an empty import. Each acknowledgement lets `SystemRepo` remove one
pending installation. If 999 of 1,000 activate, those 999 stay live. The
deployment fails and the next attempt visits only the unfinished installation.

When `dueAt` throws during import, the entire schedule rolls back. The
AgentRepo records `initializationFailed` and saves the diagnostic in
`initializationState.inputFailure`. After commit it logs the same owner
and Agent names and versions, Aggregate ID when applicable, command name,
resource ID, error message and the final page’s `aggregateIndex` or
`serviceIndex` from `caughtUpThrough`. No subscription needs retirement.

A later Aggregate can still accept commands while its Agent is unavailable.
Its `AggregateChain` reports the
failed installation to `SystemRepo`, which includes it in the next deployment.
If the import still fails, that deployment fails too.

Correct the owner rows through commands and retry initialization. A new
deployment or explicit retry advances the import attempt number in `SystemRepo`.
Each AgentRepo records `initializationState.importAttempt` when it starts
that import. After an uncertain reply, an alarm reuses the same number.
It can resume interrupted work or return the recorded failure. Only a
newer request can restart an import that failed in `dueAt`. That request
clears the import diagnostic when the new attempt starts.

## Where live delivery starts

Suppose the evaluated command at Aggregate index 121 marks a purchase paid while a user’s rewards projection is importing resources. The final page carries an inclusive checkpoint with the index (`caughtUpThrough`) and its `dispositionChainHash`. The owner VersionChain uses that checkpoint as the starting position for the AgentRepo subscription.

| Final page covers | What the rewards projection receives                                                                                                 |
| ----------------- | ------------------------------------------------------------------------------------------------------------------------------------ |
| Through 120       | Evaluated command 121 arrives through the subscription, even if the owner published it before enrollment finished.                   |
| Through 121       | The paid purchase is part of the initial view. Delivery begins at 122. The import produces no separate “became paid” change for 121. |

After eviction the AgentRepo resumes the first unfinished step. An interrupted
import resumes from its stored cursor. An uncertain enrollment reply allows
the same enrollment to repeat without rewinding delivery. An uncertain
activation reply allows the Chain to confirm the same version without
resetting producer progress. Delivery that arrives before activation
remains unacknowledged for retry. A restart preserves the installation’s existing
subscription or its [permanent input stop](#recover-from-interrupted-delivery).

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

The owner VersionChain sends evaluated commands directly to the AgentRepo.
Each new position must immediately follow the
local head. A duplicate at the head must match its `dispositionChainHash`.
If an acknowledgement is lost, the Chain can resend the committed prefix.

For each evaluated command, the AgentRepo applies all relevant operations
and commits the projected fields with the deadlines and checkpoint (`aggregateIndex` or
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

## Recover from interrupted delivery

Suppose the owner VersionChain sends positions 41 through 43 together. If
storage fails at 42, the AgentRepo keeps the rows, schedule and checkpoint
at 41. On redelivery it verifies the committed prefix against the local
checkpoint, skips 41 and applies 42 before 43. The page groups commands
for transport. The AgentRepo retains no copy of the evaluated history.

If the reply through 43 is lost, archive rollover can split the retry into
41 alone, then 42 and 43. The AgentRepo acknowledges the older page
without changing its view. When a page includes 43, its hash must match
the stored checkpoint. Neither page runs the schedule again.

If an authored `dueAt` throws at 42, the AgentRepo rolls back 42 and
permanently stops incoming changes for that installation. It records
`initializationState.inputFailure` and logs the pinned owner, Agent name
and version, schedule name, resource ID and command position. It retries
`retireAgentSubscription` on the pinned owner VersionChain until the
Chain acknowledges retirement. Other Agents and Actors keep receiving
changes.

The Agent remains active for deadlines and frozen deliveries committed
through 41, even while retirement is pending. Restarting or redeploying
the same version preserves the stop. To resume input, deploy a higher
Agent version that imports the current owner rows.

## From a deadline to a command

1. `enqueueScheduledCommands()` reads the committed local schedule without
   waiting for more owner changes. The Repo arms recovery before writing.
   One transaction rechecks the active installation, consumes the occurrence
   matching the command name, resource ID and timestamp, and queues the frozen
   command at the next `pushIndex`. The payload `{ resourceId, dueAt }` preserves the
   original timestamp even when the alarm fires late.
2. The wake starts the recovery registry’s delivery operation after enqueue.
   It returns without waiting for admission. If a reply stalls, the next
   deadline can still commit its own command. The AgentRepo submits one
   frozen command at a time in producer order to
   `AggregateChain.admitFromAggregateAgentNode` or
   `ServiceChain.admitFromServiceAgentNode`. An uncertain reply requires the
   same command and `pushIndex` on retry. A new occurrence gets its own
   position even if its payload matches an earlier one. After eviction,
   recovery finds the first pending position in the durable outbox.
3. The AgentRepo rechecks the selected installation when the reply arrives.
   A matching `agentVersion` and covering `acknowledgedPushIndex` allow it
   to clear covered deliveries from that installation. A malformed
   reply, a different version or a checkpoint behind the submitted position
   leaves the outbox intact. [Admission](/handbook/command-lifecycle#admit-an-agent-command)
   leaves the projected row unchanged. The Agent receives no execution
   callback. Its projection changes when the owner publishes evaluated work.

## When admission rejects a command

A definitive rejection, such as an invalid grant or payload, blocks the
entire Agent installation. Skipping the rejected `pushIndex` would leave a
gap in producer order. The AgentRepo stops incoming changes, consumption
and delivery. It retains the frozen outbox and records
`initializationState.admissionFailure` with the owner and Agent identities,
submitted command name, resource ID, rejected `pushIndex` and error. If
the payload lacks a readable resource ID, the diagnostic records `null`
for that field. The AgentRepo logs the same details and retries retirement
of the exact owner VersionChain subscription.

If a live `dueAt` failure already stopped input, both diagnostics survive.
Eviction and same-version deployment preserve the halt. A higher Agent
version starts fresh. Removal discards the local work.

An unavailable release or a lost reply leaves the same delivery pending
for retry. A refusal during execution after admission is an ordinary owner
`outcome`. It neither stops the Agent nor requeues the command.

## When a deadline races a change

If a cancellation reaches the Agent before it consumes a deadline, the command
is never queued. If the Agent consumes first, a later cancellation leaves the
frozen delivery intact. The owner can already have committed a change that the
Agent has yet to receive. For example, a reservation could have been purchased
or extended before the expiry command executes. The owner contract must
check that the reservation still exists, is uncommitted and is due at the
original `payload.dueAt` before releasing it. Shopping’s
[expiry contract](https://github.com/morgs32/zerospin/blob/main/examples/shopping/src/zerospin/services/promotion/ExpireReservationV1.ts)
refuses stale work with `promotion-reservation-not-releasable`. Another
contract can succeed without changes when its obligation is already complete.

For example, a reminder due at 10:00 enters the outbox at `pushIndex` 7.
While delivery is delayed, two owner commands cancel it and then restore
the same deadline. The Agent can enqueue position 8 with identical
`{ resourceId, dueAt }`. Position 7 can fulfill the restored reminder.
When position 8 executes, the owner sees the completed work and skips it.
The producer positions order deliveries. They cannot tell the owner which
business obligation remains open.

## Keep obligations through replacement

Preflight rejects a changed owner binding or schedule declaration under a
reused Agent version. A removed version cannot be selected again. Bump
`agentVersion` for behavior changes, including edits to the `dueAt` function
that leave its declared fields unchanged.

Replacement discards the previous projection, deadlines, producer position
and undelivered commands before reading the first page. An import failure
leaves the old scheduler stopped. The Chain keeps already admitted commands.
Even on the same owner release, a fresh schedule can fire a deadline the
previous Agent consumed. Keep any lasting obligation and its
completion state in the owner’s models so a fresh projection can calculate
the right deadline and the contract can prevent a repeated action.
See [how to schedule a reminder](/guides/server-and-external-work#schedule-a-reminder)
when eligibility depends on preferences or another row.

## Remove an Agent

For each removed installation, `SystemRepo` waits for
`AggregateChain.retireAgentVersion` or `ServiceChain.retireAgentVersion`.
The Chain blocks fresh pushes and delayed activation through that version.
A lost reply repeats the same retirement without disturbing admitted commands
or a newer producer.

After the Chain replies, `SystemRepo` calls
`AgentRepo.initialize({ expectedBinding: null, removedAgentVersion })` at
the stable address. Even an idle, halted Agent discards its import, projection,
checkpoint, deadlines, failures, producer position and frozen deliveries.
It keeps the stopped version to reject stale requests. If a newer selection
has superseded the removal, that installation replaces the previous data
when its import starts. A delayed cleanup cannot clear the successor.

The CLI keeps the stable AgentRepo namespace bound to the System Worker
across later deployments. It verifies the serving Worker name and namespace
even if both catalogs omit the Agent. This lets a fresh workspace reach the
same storage for interrupted cleanup or reinstallation preflight. Keeping
the binding grants no permission to push commands.

On both replacement and removal the catalog transaction records the former
owner release, Agent name and Agent version for each affected instance.
`SystemRepo` retries `retireAgentSubscription` on that exact
`AggregateVersionChain` or `ServiceVersionChain` after eviction or a lost reply.
This work can finish after deployment. On replacement it can also finish
while the new import is failing. Retiring the subscription leaves the old
producer grant intact until the Chain activates the successor. The owner
VersionChain records retirement and deletes the cursor together so that
a delayed enrollment cannot recreate it.
