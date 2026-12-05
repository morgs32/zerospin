---
title: Agent selected rows and pending wakes
---

# Agent selected rows and pending wakes

An independent Agent release binds one Aggregate or Service release. System assembly validates its selected models and claims-free ordinary contract grants. The active Agent Node Repo runs the automation under the Agent’s identity.

```mermaid
sequenceDiagram
  participant AgentWorker
  participant ServiceVersionRepo
  participant ServiceVersionChain
  participant ServiceAgentVersionChain
  participant ServiceAgentVersionRepo
  participant ServiceAgentNodeRepo
  participant ServiceChain
  ServiceAgentVersionRepo->>AgentWorker: advanceServiceAgentEnrollment(key)
  AgentWorker->>ServiceVersionRepo: readPage(cursor)
  AgentWorker->>ServiceAgentVersionRepo: importOwnerPage(cursor, page)
  AgentWorker->>ServiceAgentVersionChain: initializeCheckpoint(checkpoint)
  AgentWorker->>ServiceVersionChain: enrollAgentFromImportedCheckpoint(...)
  ServiceAgentNodeRepo->>ServiceAgentVersionRepo: repo.getNodeSnapshot()
  ServiceAgentNodeRepo->>ServiceChain: chain.admitFromServiceAgentNode(...)
```

## Annotated workflow steps

1. The projection alarm calls AgentWorker. AgentWorker reads a bounded owner page and the projection commits it with its cursor. At the final checkpoint AgentWorker initializes the Agent VersionChain, then enrolls delivery on the owner VersionChain. The projection records their acknowledgements before releasing its alarm.
   - [`AgentEnrollmentWorker.ts`](../../../packages/system-worker/src/projection/AgentEnrollmentWorker.ts) — enrolls the Agent release at its imported checkpoint on ServiceVersionChain.
2. The active Agent Node reads a snapshot from the versioned projection.
   - [`ServiceAgentNodeRepo.ts:99–118`](../../../packages/agent-worker/src/ServiceAgentNodeRepo.ts#L99-L118) — reads the snapshot through the projection Repo binding.
3. The active Node delivers a recorded wake command to the root Chain.
   - [`ServiceAgentNodeRepo.ts:186–208`](../../../packages/agent-worker/src/ServiceAgentNodeRepo.ts#L186-L208) — submits the frozen command under its Agent version and push index.

## Worker placement

For a fresh self-hosted System, AgentWorker owns the Agent Node Repos,
versioned Agent projection Repos, and Agent VersionChains.
An Agent projection consumes evaluated history from the exact owner release.
An Agent Node uses the projection snapshot and the Agent VersionChain’s selected
deltas, then submits wake commands through the matching root Chain.

The CLI provisions AgentWorker’s namespaces before publishing the first owner
releases. The staged AgentWorker binds its owner release and its own private entrypoint. A projection alarm invokes this entrypoint through `ZEROSPIN_AGENT_WORKER`. Compatible
redeploys reuse the same Agent namespace IDs. System initialization verifies the
active installation for each Agent Node after AgentWorker activation.

- [AgentWorker entrypoint](../../../packages/agent-worker/src/AgentWorker.ts)
- [Deployment placement and namespace checks](../../../packages/cli/src/deploy/utils/prepareAgentWorker.ts)

## Projection and installation

AggregateAgentVersionRepo and ServiceAgentVersionRepo materialize owner history and evaluate the release’s selections, following the Actor projection pattern. Their VersionChains publish ordered selected changes with the corresponding checkpoint. The owner’s evaluated command contains the result of owner execution independently of which Agents are declared.

The Agent declaration uses structured conditions over declared models and fields.
Relation predicates evaluate against the related model’s selected rows.
Compilation checks the dependency graph and rejects cycles and `where.RAW`.

AggregateAgentNodeRepo and ServiceAgentNodeRepo each own a stable, migratable Durable Object. During installation the Node obtains selected resources and their checkpoint from the projection. It loads its selected tables, evaluates each wake rule on its selected rows, and commits the view, pending deadlines and checkpoint together. Subscription catches up from this checkpoint before the Node processes due wakes. Historical changes used to build the projection do not invoke authored wake programs.

## Updating deadlines

Each entry in `wakeRules` names a selection. For each confirmed row in that selection, `wakeAt({ row, db })` returns an absolute millisecond deadline or `null`. Its synchronous queries can read other selected rows. For example, a change to one purchase item can change the deadline for its purchase.

On a nonempty selected delta, the Node computes deadlines against the complete confirmed view before and after applying all changes. It compares them by rule and resource. A changed timestamp schedules the occurrence. A transition to null or removal cancels it. Equal deadlines preserve the pending or consumed state. A later transition from null to the same timestamp schedules a new occurrence. The delta, checkpoint and deadline changes commit together.

## Firing a wake

After catching up, the Node scans due wakes. Inside each wake transaction it deletes the exact pending `(ruleName, resourceId, at)` entry. A successful deletion invokes `onWake.program({ resourceId, at, db, stageCommand })`. The author can read the optimistic selected view even when a preceding staged command has hidden the resource.

`yield* stageCommand(ref, payload)` evaluates the granted contract locally and returns its typed result. Local model changes become visible to the next query or stage. The addressed owner executes the command authoritatively and dispatches its external effects. A refused stage leaves earlier successful stages intact if the author catches the failure. When a failure escapes the program, its stages roll back before `onFailure` starts. An unhandled failure restores the pending wake and rolls back the transaction.

A successful callback commits wake consumption, the original command inputs for optimistic replay and the frozen outbox entries together. `AggregateChain.admitFromAggregateAgentNode` and `ServiceChain.admitFromServiceAgentNode` assign the canonical command ID when appending a fresh private push position. The Agent Node checks the returned version and acknowledged push position before deleting its outbox entry. Selected history carries the originating installation’s private push position and removes the matching optimistic input, even on an empty delta or owner refusal. Pending inputs replay in producer order against the current confirmed view. These acknowledgments can arrive in either order.

Each fresh Agent VersionRepo imports the exact owner release's resources. The final page supplies the inclusive checkpoint for its owner VersionChain subscription. If it covers 120, the first eligible command is 121. Each Agent Node separately installs its selected resources, snapshot checkpoint and ready state before running wakes. [Checkpointed Agent initialization](../../../docs/content/handbook/checkpointed-agent-initialization.md)

Before checking due wakes, the Node reads the published index of its exact owner VersionChain with `getEvaluatedCommandPage({ afterIndex: 0, maxIndex: 0 })`. It catches up through that index from the Agent VersionChain. If the owner has published a cancellation at 41 and the Agent VersionChain is still at 40, the due wake waits for the selected change at 41. Commands published after the captured index can still race with the wake.

WakeRegistry supplies Agent deadlines and due work to the shared Repo alarm. Recording a command, durable admission by the owner Chain and execution by the addressed owner release are separate steps. Commands should validate occurrence identity and eligibility at execution time when stale or repeated invocations matter.

## Initialization and replacement

The Agent registry’s `active` entry selects an exact Agent release. On initialization,
`AggregateAgentNodeRepo` compares the selected `agentVersion` and `aggregateVersion`
with its retained binding. `ServiceAgentNodeRepo` compares `agentVersion` and
`serviceVersion`. A match resumes the installed version with its pending wakes, staged commands, frozen deliveries and push checkpoint.
To change behavior, declare and select a new release.

Registration stores the accepted SystemSpec and `currentSystemSpecHash` atomically.
Replacing or removing a selected version permanently retires it for future
selection. Restoring that Agent's behavior requires a higher version. The
Agent Node Repo clears retired materialization, pending wakes and outstanding
deliveries. Each AggregateChain or ServiceChain switches admission when
`transitionAgentNodeProducer` commits locally. Until then a delayed push from
the former version can still append. Afterward even a covered retry from that
version fails. Admission of the next `pushIndex` advances the installed
version's checkpoint in the append transaction.
Initialization failure pauses the installation until explicit dev/deploy retry
or replacement. A retry captures a fresh snapshot.

`validateAgentReleases` resolves each typed command reference against the exact
owner release and checks its name, version and eligibility as a claims-free
ordinary command. It verifies projected reads and exact mutation models against the Agent’s declared view. Local staging uses that same owner contract and model graph.

A fresh installation derives wakes solely from selected state. Business obligations that must survive replacement belong in the owner models. For example, a reminder request records its due time and pending occurrence as part of the requesting command. Cancellation or fulfillment updates that occurrence.

- [Node execution and installation](../../../packages/agent-worker/src/runtime/makeAgentNodeRuntime.ts)
- [Fanout subscription and catchup](../../../packages/system-worker/src/makeFanoutSubscriber/subscribe.ts)
- [Physical alarm scheduling](../../../packages/system-worker/src/makeDORepo/makeRepoAlarms.ts)
