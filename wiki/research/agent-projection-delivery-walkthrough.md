# How AgentProjectionDelivery delivers a page

November 30, 2026. Source inspection of local main at `81524c1`, including the uncommitted selection checks in `AgentProjectionDelivery.ts`. The diagrams show the self-hosted production route. MOR-536 describes the intended cutover. [Entrypoint](../../packages/system-worker/src/AgentProjectionDelivery.ts) · [Deployment configuration](../../packages/cli/src/makeWranglerConfig.ts#L331) · [MOR-536](https://linear.app/morganatwork/issue/MOR-536/compile-active-backend-agentworkers-with-vite-and-initialize-their)

## What travels where

Shopping selects `purchases@2` on `user@1`. Its purchase selection includes rows with `paymentState` equal to `paid`. Imagine an evaluated command at Aggregate index 121 makes a purchase newly match that selection. The first arrow carries the owner’s evaluated command, including its outcome. The Agent projection computes which resources entered or left its selection. The Agent Node downstream receives those selected changes. The number 121 is illustrative. [Shopping selection](../../examples/shopping/src/zerospin/agents/purchasesAgent.ts#L23) · [Active version](../../examples/shopping/src/zerospin/system.ts#L26) · [Projection transaction](../../packages/system-worker/src/aggregateProjection/applyEvaluatedCommands/applyEvaluatedCommandsTx.ts) · [Node delivery](../../packages/system-worker/src/AggregateAgentVersionChain/AggregateAgentVersionChain.ts#L95)

```mermaid
flowchart LR
  subgraph O["Owner release Worker · user@1"]
    C["AggregateVersionChain<br/>evaluated history and subscriber cursors"]
  end
  subgraph S["Stable SystemWorker"]
    D["AgentProjectionDelivery<br/>private RPC entrypoint"]
    K["SystemRepo<br/>accepted SystemSpec"]
    D -->|read accepted declaration| K
  end
  subgraph W["AgentWorker · user/purchases"]
    R["AggregateAgentVersionRepo<br/>one user's purchases@2 view"]
    H["AggregateAgentVersionChain<br/>selected history"]
    N["AggregateAgentNodeRepo<br/>installed view for automation"]
    R -->|publish pending selected changes| H
    H -->|push selected changes| N
  end
  C -->|page of evaluated commands| D
  D -->|receive page| R
```

The private route lets a retained owner release keep one binding to the stable SystemWorker as independently deployed Agents change. The binding supplies the sending System and owner release. The stable SystemWorker resolves the namespace for the named Agent, and the full key selects the Durable Object within that namespace. That key includes the Aggregate ID, owner version and Agent version. Two versions of purchases can share a script name while addressing different projection objects. Local development omits this service binding and the queue supports direct Repo lookup. [Binding and sender props](../../packages/cli/src/makeWranglerConfig.ts#L334) · [Queue route selection](../../packages/system-worker/src/AggregateVersionChain/AggregateVersionChain.ts#L232) · [Namespace lookup](../../packages/system-worker/src/ownerOperations/releaseRepoNamespaces.ts#L52) · [Object name](../../packages/system-worker/src/AggregateAgentVersionRepo/aggregateAgentVersionRepoName.ts#L20) · [Object lookup](../../packages/system-worker/src/makeDORepo/bindRepoNamespace.ts#L26)

## When the sender can advance

```mermaid
sequenceDiagram
  participant C as AggregateVersionChain
  participant D as AgentProjectionDelivery
  participant S as SystemRepo
  participant R as AggregateAgentVersionRepo
  C->>D: receiveAggregate(key, page)
  D->>D: Decode key and page, verify bound sender
  D->>S: getAcceptedSystemSpec()
  S-->>D: Current accepted declaration
  alt Valid subscription
    D->>R: agentVersionChainFanoutSubscriber(sourceKey)
    R-->>D: Receiver for this source
    D->>R: receiver.receive(page)
    R->>R: Commit fresh model changes, checkpoint and pending output
    R-->>D: Successful RPC reply
    D-->>C: delivered
    C->>C: Advance this subscriber through last row sent
  else Subscription withdrawn
    D-->>C: withdrawn
    C->>C: Remove exact subscriber if enrollment is unchanged
  end
```

For fresh commands, the Repo checks consecutive indices and the computed `dispositionChainHash`, applies the model operations, computes the before/after selection delta, and commits the pending publication and `materializationHead` together. A replay of an already applied position skips its durable changes. If the projection commits at 121 and the reply is lost, its head can be 121 while the Chain still records 120. The Chain can retry the page. It updates `acknowledgedAggregateIndex` only after a successful delivery reply and uses the final row it actually sent, even if the source tip in `page.lastIndex` is further ahead. Publication to the Agent VersionChain and delivery to the Agent Node have separate acknowledgements. [Projection transaction](../../packages/system-worker/src/aggregateProjection/applyEvaluatedCommands/applyEvaluatedCommandsTx.ts) · [Outbox publication](../../packages/system-worker/src/aggregateProjection/makeExposedCommandOutbox.ts#L102) · [Fanout delivery and recovery](../../packages/system-worker/src/makeFanoutQueue/makeFanoutQueue.ts#L290) · [Cursor update](../../packages/system-worker/src/makeFanoutQueue/makeFanoutQueueStorage.ts#L191)

The Service path has the same division of responsibility. `ServiceVersionChain` calls `receiveService(key, page)`. The entrypoint opens `ServiceAgentVersionRepo.agentVersionRepoFanoutSubscriber(sourceKey)` and awaits its receiver. The sender records `acknowledgedServiceIndex` on the matching subscription. [Service queue](../../packages/system-worker/src/ServiceVersionChain/ServiceVersionChain.ts#L254) · [Service routing](../../packages/system-worker/src/AgentProjectionDelivery.ts#L125) · [Service receiver](../../packages/system-worker/src/ServiceAgentVersionRepo/ServiceAgentVersionRepo.ts#L93)

## Startup and promotion

Today the Agent VersionRepo starts by calling its subscriber’s `subscribe()`. That pulls a bounded prefix from its owner VersionChain, then enrolls with the Repo’s own committed index for future pushes. MOR-536 changes the starting point for a fresh projection. It calls for paging the same owner release’s resource view, installing the final checkpoint, then enrolling for the evaluated commands after it. An import ending at 120/H means AgentProjectionDelivery can carry 121 onwards. The imported prefix takes a different path. [Current startup](../../packages/system-worker/src/AggregateAgentVersionRepo/AggregateAgentVersionRepo.ts#L76) · [Catch-up and enrollment](../../packages/system-worker/src/makeFanoutSubscriber/subscribe.ts#L29) · [Proposed resource import](../handoffs/2026-11-29-handoff-vite-plus-worker-build.md#starting-checkpoint-for-purchases2)

At committed HEAD, a missing declaration yields `withdrawn`. The working-tree edit also returns `withdrawn` for a declared Agent version that is no longer selected. A sender mismatch, unavailable catalog or failed receiver RPC propagates an error and leaves delivery eligible for recovery. On withdrawal the queue deletes the matching subscription if no enrollment intervened while it awaited the route. The operation leaves evaluated history and other subscriptions intact. It happens when a delivery observes withdrawal, so even an idle, logically withdrawn subscription may still have a physical row. [Delivery decision](../../packages/system-worker/src/AgentProjectionDelivery.ts#L84) · [Enrollment revision check](../../packages/system-worker/src/makeFanoutQueue/makeFanoutQueue.ts#L317) · [Scoped deletion](../../packages/system-worker/src/makeFanoutQueue/makeFanoutQueueStorage.ts#L237)

A catalog read can precede promotion while the receiver call follows it. The current Aggregate object key and acknowledgement predicate already include Agent version. The remaining active-only requirement is that an invocation addressed to the old key must never apply the new executable’s selections. The catalog check alone cannot establish this because it occurs before the receiver call. This is a source-level interleaving and an acceptance condition. No runtime promotion or failure-injection scenario was run for this note. [Receive sequence](../../packages/system-worker/src/AgentProjectionDelivery.ts#L104) · [Exact subscriber identity](../../packages/system-worker/src/AggregateVersionChain/AggregateVersionChain.ts#L224) · [Cutover requirements](../handoffs/2026-11-29-handoff-vite-plus-worker-build.md#retirement-and-in-flight-delivery)
