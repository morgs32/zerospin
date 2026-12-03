---
title: Checkpointed Agent initialization
description: Learn when a backend Agent starts and which changes belong to its initial view.
order: 11
---

**Checkpointed Agent initialization** gives a fresh backend Agent a starting view of its owner’s resources. The checkpoint on the final resource page marks the last evaluated command included in that view. Live delivery to the projection starts with the next evaluated command.

## When an Agent starts

Suppose Shopping adds a rewards Agent to its user Aggregate. Deployment schedules initialization for every registered user. Registering another user schedules the selected rewards Agent for that user. The application does not need to request a Node.

Each Agent Node commits its verified snapshot, matching checkpoint and wake schedule together, then calls its AggregateChain or ServiceChain to activate the new Agent version. Until that Chain commits activation, it can admit in-flight pushes under the predecessor’s exact accepted grant, even when the deployment omits its declaration. Each Chain switches independently. Deployment completes after every affected Chain has committed activation, including installations with no pending wake.

## Where live delivery starts

Suppose the evaluated command at Aggregate index 121 marks a purchase paid while a user’s rewards projection is importing resources. The final page carries an inclusive checkpoint with the index (`caughtUpThrough`) and its `dispositionChainHash`. The projection installs the imported resources and checkpoint together. AgentWorker then initializes the Agent VersionChain and enrolls delivery on the owner VersionChain from that position.

| Final page covers | What the rewards projection receives                                                                                                 |
| ----------------- | ------------------------------------------------------------------------------------------------------------------------------------ |
| Through 120       | Evaluated command 121 arrives through the subscription, even if the owner published it before enrollment finished.                   |
| Through 121       | The paid purchase is part of the initial view. Delivery begins at 122. The import produces no separate “became paid” change for 121. |

The Agent Node then installs selected resources from the ready projection. Its own snapshot checkpoint determines which selected changes it receives next. If that snapshot already includes the paid purchase, the Node starts with it in view.
