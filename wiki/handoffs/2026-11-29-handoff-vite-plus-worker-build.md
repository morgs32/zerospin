# Vite+ for Zerospin Worker builds

**Canonical implementation spec** [MOR-536 — Compile active backend AgentWorkers with Vite+ and initialize their projections from owner resources](https://linear.app/morganatwork/issue/MOR-536/compile-active-backend-agentworkers-with-vite-and-initialize-their).

**Date** 2026-11-29  
**Focus** Compile the active backend Agent and its exact owner into one Worker per named Agent in each Instance. Withdraw retired subscriptions at retirement commit and establish the new backend Agent’s projection from owner history.

## Goal

Let `zerospin cloud deploy` and self-hosted `zerospin deploy` discover the same authored Workers and build a selected Worker with Vite+. Each deployment path uploads the resulting JavaScript as built. The [Cloud sketch](../../../cloud/README.md#cli--cloud) defines the whole-System JSON request and the local passthrough prototype’s success condition.

## Done

1. Morgan chose **Vite+**. This supersedes the earlier Wrangler compiler recommendation in the [tooling research](../research/cloud-worker-compiler-choice.md). The shared Vite+ build is still a design.
2. Keep named imports in the System declaration as the source of release identity. The existing loader enforces this at discovery time. Enumerate Workers before compilation. Cloud builds every declared Worker. Self-hosted deployment selects the Workers it needs to stage. [Discovery research](../research/cli-worker-bundle-discovery.md)
3. Compile one module per Aggregate release, one per Service release, and one per Agent. For Aggregate and Service Agents, remove browser Agent sessions. The SystemSpec selects the active backend Agent. Compile only that Agent release and its exact owner release. Promoting Shopping’s `purchases@2` updates the existing `user/purchases` script in the Instance. Cloud receives the Aggregate or Service name and Agent name and derives the instance-specific script name. [Self-hosted Agent entrypoint](../../packages/cli/src/deploy/utils/writeAgentWorkerEntrypoint.ts) · [Cloud design](../../../cloud/README.md#cli--cloud)
4. Fail before upload if a compiled Worker still imports a required local file. Name the Worker and the unresolved import. Runtime-provided imports such as `cloudflare:workers` can remain external. Pause to review any proposed divergence between Cloud and self-hosted deployment.
5. Morgan chose a dedicated Zerospin-owned Vite+ configuration for both deployment commands. The Worker compiler skips the application Vite config entirely. Implementation is pending.
6. Both deployment commands resolve authored Worker imports using the project’s TypeScript path mappings. Shopping’s `tsconfig.json` maps `@/*` to `./src/*`. [Shopping tsconfig](../../examples/shopping/tsconfig.json)
7. Remove `systemId` from authored configuration and remove `ZEROSPIN_SYSTEM_ID` from Worker runtime bindings in both deployment modes. This supersedes the proposed AgentWorker binding. Implementation is pending. [Current Agent entrypoint](../../packages/cli/src/deploy/utils/writeAgentWorkerEntrypoint.ts) · [Current Wrangler configuration](../../packages/cli/src/makeWranglerConfig.ts)
8. The Cloud deployment key selects exactly one Instance. The Cloud bundle omits `systemId`. The local digest-only prototype only verifies bundle receipt.
9. Each Instance owns its whole deployed System, including every Worker, Repo, and Chain. Each Instance owns a persistent `SYSTEM_REPO` Durable Object namespace in both deployment modes. Redeploys reuse that namespace. `SystemWorker` opens the Instance’s catalog with `env.SYSTEM_REPO.getByName("system")`. The current self-hosted lookup still uses `systemId`. [Current lookup](../../packages/system-worker/src/SystemWorker.ts) · [Cloud sketch](../../../cloud/README.md#registration-on-either-deploy)

## Generated Agent entrypoint

Today the self-hosted CLI emits a main module with four re-exports and a sibling config module that Wrangler aliases as `config`. The proposed single entrypoint imports the active Shopping Agent and the executable Aggregate release it declares. Both deploy commands compile that entrypoint with the same Vite+ configuration. The following factory signature is proposed. [Current entrypoint writer](../../packages/cli/src/deploy/utils/writeAgentWorkerEntrypoint.ts) · [Shopping declarations](../../examples/shopping/src/zerospin/agents/purchasesAgent.ts)

```ts
import { makeAggregateAgentWorker } from '@zerospin/agent-worker';
import { purchasesAgentV2 } from '@/zerospin/agents/purchasesAgent';
import { userAggregateReleaseV1 } from '@/zerospin/aggregates/user/userAggregateReleaseV1';

const {
  AgentWorker,
  AggregateAgentNodeRepo,
  AggregateAgentVersionRepo,
  AggregateAgentVersionChain,
} = makeAggregateAgentWorker({
  agentRelease: purchasesAgentV2,
  aggregateRelease: userAggregateReleaseV1,
});

export default AgentWorker;
export {
  AggregateAgentNodeRepo,
  AggregateAgentVersionRepo,
  AggregateAgentVersionChain,
};
```

1. The compiler passes the selected pair directly to the factory. The generated module requires no release registry, version selector, config sibling, Wrangler alias, or global `configureAuthoredWorker` call. The accepted SystemSpec and durable Instance catalog still govern deployment and admission. Supplying the complete accepted SystemSpec hash through the deployment binding for Repo registration remains proposed. [Current runtime configuration](../../packages/system-worker/src/workerConfiguration/workerConfiguration.ts)
2. Keep the backend projection. In Shopping, `AggregateAgentVersionRepo` materializes the view for `user@1/purchases@2`. `AggregateAgentNodeRepo` consumes it to run the selected automation. Removing browser Agent sessions removes the requirement to serve a version-addressed observer. The same rule applies to Service Agents. [Current Aggregate Node](../../packages/agent-worker/src/AggregateAgentNodeRepo.ts) · [Current Service Node](../../packages/agent-worker/src/ServiceAgentNodeRepo.ts)
3. Verify the final compiled JavaScript excludes `purchasesAgentV1`. Shopping defines both release values in the same source file, so the generated import alone does not prove the unused release initializer was eliminated. [Purchases module](../../examples/shopping/src/zerospin/agents/purchasesAgent.ts)

## Retirement and in-flight delivery

Withdraw the `purchases@1` subscription as soon as retirement commits. Promotion proceeds without waiting for pending pages to drain. A retry for that exact subscription observes withdrawal even if physical cleanup is still pending. A delayed page, retry, acknowledgement, or alarm for `purchases@1` must never execute against the `purchases@2` pair or advance its checkpoint. Cleanup must survive a restart without loading `purchasesAgentV1`. Retiring an Agent does not undo an admitted command.

Today `AgentProjectionDelivery.receiveAggregate` and `receiveService` return `withdrawn` for a missing declaration. A declared but inactive release passes this check today. The new design needs an authoritative retirement check for the exact Agent and owner versions. A failed RPC alone cannot establish retirement. Keep withdrawal distinct from a receiver acknowledgement and preserve delivery owed to other subscribers. [Projection routing](../../packages/system-worker/src/AgentProjectionDelivery.ts) · [Fanout queue](../../packages/system-worker/src/makeFanoutQueue/makeFanoutQueue.ts)

## Starting checkpoint for purchases@2

Use the resource import already implemented for AggregateActorVersionRepo as the design for a fresh AggregateAgentVersionRepo. Today the Agent path still starts with evaluated-command replay and `AggregateAgentNodeRepo` calls `synchronizeSelectedHistory()` before requesting a snapshot. Replace that bootstrap in the active-only design. [Current Agent calls](../../packages/agent-worker/src/AggregateAgentNodeRepo.ts) · [Implemented Actor enrollment](../../packages/system-worker/src/AggregateActorVersionRepo/AggregateActorVersionRepo.ts)

1. For each user Aggregate, the purchases@2 Repo pages the same user's `user@1` AggregateVersionRepo with `readPage(cursor)`. Persist the staged changes and paging cursor together so an interrupted import resumes. Import the owner model resources and deletion markers needed to evaluate purchases@2's selections. The final page supplies the inclusive owner checkpoint `{ caughtUpThrough, dispositionChainHash }`. Install the staged resources and materialization head together. [Owner page reader](../../packages/owner-release-worker/src/AggregateVersionRepo/readPage.ts) · [Actor import transaction](../../packages/system-worker/src/projection/makeActorEnrollment.ts)
2. Give AggregateAgentVersionChain an initial checkpoint at that same index and hash. Enroll the exact purchases@2 subscription on the owner's AggregateVersionChain at the imported index. Both operations must be retryable if the resource commit succeeds and either acknowledgement is lost. Owner resource commits can precede publication on AggregateVersionChain, so first enrollment must accept the verified imported position and deliver the subsequent evaluated commands as they are published. An established subscription keeps its own cursor. [Actor precedent](../../packages/system-worker/src/resourceBranch/enrollActorFromImportedCheckpoint/enrollActorFromImportedCheckpoint.ts)
3. Once the purchases@2 projection is ready, AggregateAgentNodeRepo installs its selected resources and their matching checkpoint in one transaction. If the projection has advanced since import, the Node uses the checkpoint actually captured with the snapshot. AggregateAgentVersionChain delivers subsequent deltas from the installed Node position. The imported prefix supplies current state without generating a selected-history entry for every earlier command. Expose the backend snapshot independently of browser Agent sessions. [Snapshot capture](../../packages/system-worker/src/aggregateProjection/getSnapshot/getSnapshot.ts) · [Node install](../../packages/agent-worker/src/runtime/makeAgentNodeRuntime.ts)

## Worker coordination and durable state

Use Worker entrypoints to sequence calls across durable owners. Each Repo or Chain owns its atomic state changes, checkpoints, pending delivery, and recovery.

1. **Existing Aggregate projection delivery.** `AgentProjectionDelivery.receiveAggregate` verifies the sending Aggregate release, checks the accepted declaration, opens the receiver with `AggregateAgentVersionRepo.agentVersionChainFanoutSubscriber(...)`, and awaits and decodes the reply from `receiver.receive(page)` before returning `delivered`. For newly applied input, the Repo applies model changes, records any pending exposed commands, and advances `materializationHead` in one transaction. A successful reply covers that commit. Outbound delivery can still be pending. [Entrypoint](../../packages/system-worker/src/AgentProjectionDelivery.ts) · [Receiver](../../packages/system-worker/src/AggregateAgentVersionRepo/AggregateAgentVersionRepo.ts) · [Transaction](../../packages/system-worker/src/aggregateProjection/applyEvaluatedCommands/applyEvaluatedCommandsTx.ts)
2. **Proposed Service deployment.** `StableWorker.deployServiceRelease` awaits `SystemRepo.registerSystemSpec`, then `ServiceChain.enrollRelease`, then `ServiceVersionRepo.initializeThrough(initializationThroughIndex)`. The catalog transaction commits before enrollment. The ServiceChain owns enrollment and its boundary, and the ServiceVersionRepo owns initialization through that boundary. [Service deployment sketch](../../../cloud/README.md#registration-on-either-deploy)
3. **Proposed WebSocket routing.** Today `SystemWorker.fetch` and `SystemRepo.handleFetch` both validate the upgrade and ticket parameters, and `SystemRepo.handleFetch` forwards the socket. Move request validation and forwarding into `SystemWorker.fetch`. It validates once, calls the proposed `SystemRepo.consumeSessionWebSocketTicket(ticket, sessionFamily)` RPC, then calls `forwardSessionSocket(request, admission)`. SystemRepo atomically spends the one-time ticket. SystemWorker strips incoming Zerospin headers and derives the destination and trusted headers from the returned admission. A failed forward leaves the ticket spent. [SystemWorker](../../packages/system-worker/src/SystemWorker.ts) · [Current handler](../../packages/system-worker/src/SystemRepo/handleFetch/handleFetch.ts) · [Ticket spend](../../packages/system-worker/src/SystemRepo/sessionWebSocketTickets/consumeSessionWebSocketTicket.ts) · [Forwarding](../../packages/system-worker/src/SystemRepo/handleFetch/forwardSessionSocket.ts)

## Suggested skills

1. `$grill-me` and `$grill-with-docs` for the walkthrough and one design decision at a time.

## Pointers

1. [Shopping System declaration](../../examples/shopping/src/zerospin/system.ts) · [Purchases Agent releases](../../examples/shopping/src/zerospin/agents/purchasesAgent.ts)
2. [Current generated Agent entrypoint](../../packages/cli/src/deploy/utils/writeAgentWorkerEntrypoint.ts) · [Wrangler config](../../packages/cli/src/makeWranglerConfig.ts)
3. [AgentWorker runtime](../../packages/agent-worker/src) · [Self-hosted workflow](../architecture/SelfHostedDeployment.md) · [Cloud build contract](../../../cloud/README.md#cli--cloud)

## Open decision

1. Should both deployment commands report promotion complete only after the purchases@2 Node has installed its verified starting snapshot for each user covered by the promotion? Distinguish this readiness condition from the settled immediate withdrawal of purchases@1.
