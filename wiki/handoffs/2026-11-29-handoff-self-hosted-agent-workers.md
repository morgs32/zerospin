# Self-hosted deployment of one AgentWorker per Agent

**Date** 2026-11-29  
**Focus** Interview Morgan about refactoring self-hosted `zerospin deploy`.

## Goal

Design the self-hosted deployment flow for a System with two Agents. Each Agent gets its own independently deployed AgentWorker. Walk through the first deploy and a redeploy that changes only one Agent.

## Done

1. Morgan settled the deployment unit for both Cloud and self-hosted deployment. “AgentWorker” names the deployment. “Agent release” identifies the authored code. The [hosted decision](../../../zerospinner/wiki/handoffs/MOR-483-handoff-agent-command-admission.md#agreed-decisions) gives the rationale.
2. The [Cloud design](../../../cloud/README.md#review-cloud-and-self-hosted-deployment-together) records the standing instruction to pause and review each divergence. The Cloud bundle contains one compiled module per Agent.
3. Today's self-hosted CLI calls `prepareAgentWorker` to prepare one shared AgentWorker. Its `makeAgentWranglerConfig` derives one script name from the System Worker name, aliases the project configuration, and installs the Agent Durable Object bindings. The refactor is still at the design stage.
4. Compare the candidate Agent selections with the System Instance's currently accepted SystemSpec. Stage added and replaced Agents, process removals and leave unchanged Agents alone. A retry resumes pending activation even when the specs already match. The [source review](../research/self-hosted-agent-worker-deployment.md) traces the catalog, Cloudflare version IDs, local CLI recovery record and Node initialization.
5. Morgan authorized a hard cutover for the affected self-hosted System Instance and environment. During execution, verify the Cloudflare account, scripts, namespaces and related deployment records, reset the affected state to an empty baseline, and initialize the per-Agent layout. Remove the shared AgentWorker path and switch its callers. This one-time reset is separate from ordinary redeploy and activation recovery.
6. Self-hosted `zerospin deploy` reads `ZEROSPIN_INSTANCE_ID` from the deployment environment. Staging and production each supply their own stable ID. Cloud resolves the corresponding Instance ID through its deployment key.
7. Use the actual Cloudflare script names `{instanceId}--{systemName}--aggregate--{aggregateName}--{agentName}` and `{instanceId}--{systemName}--service--{serviceName}--{agentName}`. The double hyphen separates fields. The selected release version can change under the same script name.

8. In both self-hosted Zerospin and greenfield Cloud, `AggregateAgentVersionRepo` catches up and subscribes to `AggregateVersionChain` at its committed `aggregateIndex`. The Chain pushes subsequent evaluated-command pages and advances that subscriber's `acknowledgedAggregateIndex` after its projection confirms delivery. A new Agent can enroll against an existing owner release. [Projection delivery research](../research/agent-projection-history-delivery.md)

## Remaining

1. Decide how a retained `AggregateVersionChain` resolves the exact `AggregateAgentVersionRepo` across independently deployed AgentWorkers, including a declared version used only by observers.
2. Sketch the calls that build each Agent module and reach registered Nodes processing removal. Compare the proposed flow with Cloud at each divergence.

## Suggested skills

1. `$grill-me` and `$grill-with-docs` for one material decision at a time, with a recommendation grounded in current source.
2. `$use-morgs32-wiki-patterns` for repository conventions.

## Pointers

1. [Self-hosted deployment workflow](../architecture/SelfHostedDeployment.md)
2. [AgentWorker configuration and bindings](../../packages/cli/src/makeWranglerConfig.ts)
3. [AgentWorker preparation](../../packages/cli/src/deploy/utils/prepareAgentWorker.ts)
4. [Self-hosted CLI deployment](../../packages/cli/src/deploy/deployWranglerFn.ts)
5. [Related Agent release retirement work](MOR-532-handoff-agent-release-retirement.md)
