---
title: Agent selected rows and pending wakes
updated: 2026-12-19
---

# Agent selected rows and pending wakes

An independent Agent release binds one Aggregate or Service release. System assembly validates its selected models and claims-free ordinary contract grants. The active Agent Node Repo runs the automation under the Agent’s identity.

## Trigger

1. SystemRepo records installations for each changed Service Agent and every registered instance of each changed Aggregate Agent, including instances without a Node. Unchanged selections keep their checkpoints and any unfinished installation.
   - [`recordAgentInstallations.ts:68-113`](../../../packages/system-worker/src/SystemRepo/registerSystemSpec/recordAgentInstallations.ts#L68-L113) — retains matching work and reads affected Aggregate IDs in the catalog transaction.
2. A later Aggregate registration initializes the current selection through its own AggregateChain. If installation fails, SystemRepo records it for the next explicit retry or deployment. The instance stays outside the promotion already in progress.
   - [`initializeAgentNodes.ts:17-37`](../../../packages/system-worker/src/AggregateChain/initializeAgentNodes.ts#L17-L37) — initializes each named Node and reports a persisted failure.
   - [`recordAgentInstallations.ts:40-66`](../../../packages/system-worker/src/SystemRepo/registerSystemSpec/recordAgentInstallations.ts#L40-L66) — tracks failed registrations separately and retries only bindings that are still selected.

## Installing a Service Agent

```mermaid
sequenceDiagram
  participant SystemRepo
  participant ServiceAgentNodeRepo
  participant ServiceAgentVersionRepo
  participant ServiceAgentVersionChain
  participant ServiceChain
  SystemRepo->>ServiceAgentNodeRepo: node.initialize(...)
  opt No committed checkpoint for this installation
    ServiceAgentNodeRepo->>ServiceAgentVersionRepo: repo.finishEnrollment()
    ServiceAgentNodeRepo->>ServiceAgentVersionRepo: repo.getNodeSnapshot()
    ServiceAgentNodeRepo->>ServiceAgentNodeRepo: Commit selected rows, wakes and checkpoint N
  end
  ServiceAgentNodeRepo->>ServiceAgentVersionChain: nodeFanout.subscribe({ ...key, currentIndex: N })
  ServiceAgentVersionChain-->>ServiceAgentNodeRepo: Subscription committed
  ServiceAgentNodeRepo->>SystemRepo: Recheck selection
  ServiceAgentNodeRepo->>ServiceChain: chain.activateAgentVersion(...)
  ServiceChain-->>ServiceAgentNodeRepo: Activation committed
  ServiceAgentNodeRepo->>ServiceAgentNodeRepo: Record ready
  ServiceAgentNodeRepo-->>SystemRepo: Installation complete
  ServiceAgentVersionChain->>ServiceAgentNodeRepo: receive(changes after N)
  ServiceAgentNodeRepo-->>ServiceAgentVersionChain: Applied through last delivered command
```

## Annotated workflow steps

1. SystemRepo requests the selected owner and Agent versions.
   - [`initializeAgentNodes.ts:35-49`](../../../packages/system-worker/src/SystemRepo/initialize/initializeAgentNodes.ts#L35-L49) — rechecks the selection before invoking the Node.
2. The Node waits for the projection to finish enrollment. The projection alarm can also advance it.
   - [`AgentEnrollmentWorker.ts:93-121`](../../../packages/system-worker/src/projection/AgentEnrollmentWorker.ts#L93-L121) — imports owner pages, initializes the Agent VersionChain at the inclusive checkpoint and enrolls delivery on the owner VersionChain.
   - [`makeAgentEnrollment.ts:33-52`](../../../packages/system-worker/src/projection/makeAgentEnrollment.ts#L33-L52) — records acknowledgement and serializes enrollment with alarm recovery.
3. [`ServiceAgentNodeRepo`](../../../packages/agent-worker/src/ServiceAgentNodeRepo.ts) calls `getNodeSnapshot()`. The projection [publishes through the captured index and verifies its hash](./SelectedViews.md#captured-snapshots-and-private-progress). That snapshot’s own `serviceIndex` (or `aggregateIndex` for an Aggregate) is N.
4. While `initializing`, the Node verifies the binding and commits selected rows, `materializationHead` and derived wakes in one synchronous transaction. A matching head proves that even an empty snapshot committed.
5. The Node subscribes directly at the committed N. [`nodeFanout.subscribe`](../../../packages/system-worker/src/agentNodeFanout/makeAgentNodeFanout.ts) arms recovery and persists `nodeDeliveryAcknowledgement.acknowledgedIndex` at the greater of N and the existing acknowledgement. A failed call keeps the installation pending and prevents activation.
6. The Node rechecks selection and calls `ServiceChain.activateAgentVersion` or `AggregateChain.activateAgentVersion`. Each Chain commits the producer or acknowledges its earlier activation.
   - [`transitionAgentNodeProducerTx.ts:17-52`](../../../packages/system-worker/src/agentNodeProducer/transitionAgentNodeProducerTx.ts#L17-L52) — preserves a live checkpoint on retry and rejects a retired version.
7. The Node records `ready` after the activation reply. SystemRepo clears that installation and releases the predecessor subscription for cleanup.
   - [`AgentNodeRepo.finishInstallation`](../../../packages/agent-worker/src/runtime/makeAgentNodeRuntime.ts) — retries lost subscription and activation replies from the committed head. All RPCs run outside local transactions.
   - [`initializeAgentNodes.ts:117-137`](../../../packages/system-worker/src/SystemRepo/initialize/initializeAgentNodes.ts#L117-L137) — retains failed installations and rechecks the selection before clearing successful ones.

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

AggregateAgentNodeRepo and ServiceAgentNodeRepo each own a stable, migratable Durable Object. During [checkpointed initialization](../../../docs/content/handbook/checkpointed-agent-initialization.md) the Agent VersionChain retains changes after N, including changes published before subscription. Historical changes used to build the projection never invoke authored wake programs. A ready Node resumes its schedule after eviction without subscribing again.

AggregateAgentVersionChain and ServiceAgentVersionChain push retained pages through a [source-bound `receive` method](../../../packages/agent-worker/src/runtime/makeAgentNodeSubscriber.ts). Delivery before readiness fails and leaves the acknowledgement in place for retry. The Node skips duplicates and rejects a conflicting head hash or a gap. It commits each selected delta, deadline changes, matching prediction removal and updated index and `dispositionChainHash` together, even for an empty delta. Only after a successful reply does fanout advance its acknowledgement through the last delivered row. A missing position blocks that delivery and can hide new deadlines indefinitely. The Agent VersionChain retains history for retry.

## Updating deadlines

Each entry in `wakeRules` names a selection. For each confirmed row in that selection, `wakeAt({ row, db })` returns an absolute millisecond deadline or `null`. Its synchronous queries can read other selected rows. For example, a change to one purchase item can change the deadline for its purchase.

On a nonempty selected delta, the Node computes deadlines against the complete confirmed view before and after applying all changes. It compares them by rule and resource. A changed timestamp schedules the occurrence. A transition to null or removal cancels it. Equal deadlines preserve the pending or consumed state. A later transition from null to the same timestamp schedules a new occurrence. Before applying each selected delta, `AgentNodeRepo.applySelectedDelta` arms the shared Repo alarm. The delta, checkpoint and deadline changes commit together. An interrupted installation resumes from its durable selection and checkpoint.

- [Selected delta](../../../packages/agent-worker/src/runtime/makeAgentNodeRuntime.ts) — guards the local transaction that applies each command and advances the selected head.

## Firing a wake

The ready Node calls `materialization.dueWakes(db, Date.now())` on its committed schedule. It rechecks selection before each transaction and readiness inside it. [`materialization.consumeWake`](../../../packages/core/src/agent/materializeAgentView.ts) invokes `onWake.program({ resourceId, at, db, stageCommand })` only if deleting the exact pending `(ruleName, resourceId, at)` succeeds. The author can read the optimistic selected view even when a preceding staged command has hidden the resource.

`yield* stageCommand(ref, payload)` evaluates the granted contract locally and returns its typed result. Local model changes become visible to the next query or stage. The addressed owner executes the command authoritatively and dispatches its external effects. A refused stage leaves earlier successful stages intact if the author catches the failure. When a failure escapes the program, its stages roll back before `onFailure` starts. An unhandled failure restores the pending wake and rolls back the transaction.

The Agent Node arms recovery before running the synchronous wake transaction. A successful callback commits wake consumption, the original command inputs for optimistic replay and the frozen outbox entries together. `AggregateChain.admitFromAggregateAgentNode` and `ServiceChain.admitFromServiceAgentNode` assign the canonical command ID when appending a fresh private push position. The Agent Node checks the returned version and acknowledged push position before deleting its outbox entry. Selected history carries the originating installation’s private push position and removes the matching optimistic input, even on an empty delta or owner refusal. Pending inputs replay in producer order against the current confirmed view. These acknowledgments can arrive in either order.

Suppose a deadline is overdue at position 40. Applying the cancellation at 41 first prevents the callback, including on the first alarm after installation. If the alarm runs first at 40, the Node can stage a command even when both VersionChains have published 41. At authoritative execution the contract must check occurrence identity and current eligibility. A successful callback that stages nothing still consumes the occurrence. Skipping a required attempt based on stale local settings can lose it permanently.

WakeRegistry schedules unfinished installation, deadlines and pending deliveries. The ready Node alarm neither reads the owner’s published position nor pulls selected history. Even if wake processing fails, it rechecks the active installation and calls `storage.drain(agentVersion)` for previously committed deliveries. A matching `agentVersion` and `acknowledgedPushIndex` covering the submitted `pushIndex` prove admission. The matching selected command retires the prediction independently, as specified in [ADR 033](../../adrs/033-node-to-chain-admission.md#ordered-agent-push-replies).

## Initialization and replacement

Each entry in the owning Aggregate or Service's `agents` map supplies one exact
Agent release. On initialization,
`AggregateAgentNodeRepo` compares the selected `agentVersion` and `aggregateVersion`
with its retained binding. `ServiceAgentNodeRepo` compares `agentVersion` and
`serviceVersion`. A match resumes the installed version with its pending wakes, staged commands, frozen deliveries and push checkpoint.
To change behavior, replace the entry with a higher Agent version.

Registration permanently retires the predecessor for future selection. The Agent Node discards its old view, pending wakes and outstanding deliveries. A push already sent can still reach a Chain where the predecessor is active. The Chain resolves its exact accepted grant even when the serving SystemSpec omits that Agent version. The addressed owner release must still support the contract and validate the payload. The append transaction rechecks the active producer. After the switch even a covered predecessor retry fails.

- [`getAcceptedSystemSpec.ts:42-57`](../../../packages/system-worker/src/SystemRepo/getAcceptedSystemSpec/getAcceptedSystemSpec.ts#L42-L57) — matches the owner name and version together with the selected Agent name and version.
- [`admitServiceAgentCommandTx.ts:30-47`](../../../packages/system-worker/src/ServiceChain/admitServiceAgentCommandTx.ts#L30-L47) — checks the producer before acknowledging a retry and advances its checkpoint with a fresh append.
- [`admitAggregateAgentCommandTx.ts:54-69`](../../../packages/system-worker/src/AggregateChain/admitAggregateAgentCommandTx.ts#L54-L69) — enforces the same order on the addressed Aggregate instance.

Each Chain switches independently. Deployment waits for all affected Chains to acknowledge activation. An interrupted Node retries from its committed checkpoint without waiting for a business deadline. A retained `initializationFailed` error blocks success and pauses automatic retries. Explicit dev or deploy retry takes a fresh snapshot.

- [Agent Node recovery](../../../packages/agent-worker/src/runtime/makeAgentNodeRuntime.ts) — schedules incomplete installations and checks `retryFailed` for a persisted failure.

With no successor, SystemRepo calls `retireAgentVersion` for the last selected version. Retiring version 2 during installation closes version 1 and prevents a delayed version 2 activation. A stale retirement leaves a newer live producer intact. Removal can complete before the old Node wakes to stop. After local retirement or replacement, SystemRepo retries `retireAgentSubscription` on the exact former owner VersionChain until it acknowledges cleanup. This work can outlive deployment.

- [`retireAgents.ts:105-160`](../../../packages/system-worker/src/SystemRepo/initialize/retireAgents.ts#L105-L160) — records the Chain’s retirement acknowledgement for the affected instance.
- [`retireAgents.ts:163-211`](../../../packages/system-worker/src/SystemRepo/initialize/retireAgents.ts#L163-L211) — deletes each pending cleanup row only after the corresponding VersionChain replies.

## Hosted deployment

SystemRepo commits the verified executable pins and selected catalog together and releases the wake pause so the replacement can register and install. It keeps the deployment attempt pending while the affected Chains switch. An interrupted attempt resumes with its verified pins. A retained installation error yields a failed deployment result. Only after all required acknowledgements can SystemRepo advance the serving order and record a successful result. A newer attempt can replace or remove a stalled selection. Before overwriting the same Agent address, it must prepare restoration for the exact installed executable.

- [`hostedDeployment.ts:481-554`](../../../packages/system-worker/src/SystemRepo/hostedDeployment/hostedDeployment.ts#L481-L554) — checks the current installation before transferring a pending attempt.
- [`hostedDeployment.ts:755-811`](../../../packages/system-worker/src/SystemRepo/hostedDeployment/hostedDeployment.ts#L755-L811) — reuses verified pins on recovery and starts Agent installation after publishing the selection.
- [`hostedDeployment.ts:812-854`](../../../packages/system-worker/src/SystemRepo/hostedDeployment/hostedDeployment.ts#L812-L854) — rechecks the attempt and catalog before recording failure or completing deployment.

## Authored behavior

`validateAgentReleases` resolves each typed command reference against the exact
owner release and checks its name, version and eligibility as a claims-free
ordinary command. It verifies projected reads and exact mutation models against the Agent’s declared view. Local staging uses that same owner contract and model graph.

A fresh installation derives wakes solely from selected state. Business obligations that must survive replacement belong in the owner models. For example, a reminder request records its due time and pending occurrence as part of the requesting command. Cancellation or fulfillment updates that occurrence.

- [Node execution and installation](../../../packages/agent-worker/src/runtime/makeAgentNodeRuntime.ts)
- [Agent VersionChain subscription and delivery](../../../packages/system-worker/src/agentNodeFanout/makeAgentNodeFanout.ts)
- [Physical alarm scheduling](../../../packages/system-worker/src/makeDORepo/makeRepoAlarms.ts)
