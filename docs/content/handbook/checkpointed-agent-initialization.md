---
title: Checkpointed Agent initialization
description: Learn when a backend Agent starts and which changes belong to its initial view.
order: 11
---

**Checkpointed Agent initialization** gives a fresh backend Agent a starting view of its owner’s resources. The checkpoint on the final resource page marks the last evaluated command included in that view. Live delivery to the projection starts with the next evaluated command.

## When an Agent starts

Suppose Shopping adds a rewards Agent to its user Aggregate. Deployment covers every registered user, including users who have never had a rewards Agent. A user registered later gets the selected Agent automatically. Redeploying an unchanged Agent preserves its checkpoint and pending wakes.

When Shopping replaces `rewards@1` with `rewards@2`, each user’s Agent Node commits its selected rows, checkpoint and wake schedule together. It subscribes to the Agent VersionChain from that checkpoint, checks that version 2 is still selected and asks the user’s AggregateChain to activate it. Until activation commits, AggregateChain can still admit valid version 1 pushes already in flight, even if the new deployment omits version 1. Afterward it rejects version 1 retries.

Each user’s Agent can start independently. Deployment waits for every affected AggregateChain to acknowledge activation, even when the snapshot is empty. A Service Agent follows the same rule with one ServiceChain. If initialization records a wake-rule error, fix the cause and retry development startup or deployment. Ordinary alarms leave that failure paused.

## Where live delivery starts

Suppose the evaluated command at Aggregate index 121 marks a purchase paid while a user’s rewards projection is importing resources. The final page carries an inclusive checkpoint with the index (`caughtUpThrough`) and its `dispositionChainHash`. The projection installs the imported resources and checkpoint together. AgentWorker then initializes the Agent VersionChain and enrolls delivery on the owner VersionChain from that position.

| Final page covers | What the rewards projection receives                                                                                                 |
| ----------------- | ------------------------------------------------------------------------------------------------------------------------------------ |
| Through 120       | Evaluated command 121 arrives through the subscription, even if the owner published it before enrollment finished.                   |
| Through 121       | The paid purchase is part of the initial view. Delivery begins at 122. The import produces no separate “became paid” change for 121. |

The Agent Node then installs selected resources from the ready projection. Its own snapshot checkpoint determines which selected changes it receives next. If that snapshot already includes the paid purchase, the Node starts with it in view. Otherwise the Agent VersionChain pushes the change, even if it was published during installation.

An interrupted subscription or activation keeps deployment pending. The Node retries from its committed checkpoint, including for an empty snapshot. Delivery that reaches the Node before activation completes remains unacknowledged for retry. Once ready, the Node keeps its subscription across restarts.

## When a wake races a change

Suppose a reminder is already overdue in the snapshot. If the Node applies a cancellation first, the callback never runs. If the alarm runs first, the callback can stage a reminder even when the owner has already recorded the cancellation. The Node uses its committed view while delivery is delayed. A missing change can also delay discovery of a new deadline indefinitely.

For work that must be attempted, stage a command with the occurrence identity and expected deadline. Have the contract check both and decide whether to act at execution time. A successful callback consumes the occurrence even if it stages nothing. See [Agent wake rules](/reference/browser#agent-wake-rules).
