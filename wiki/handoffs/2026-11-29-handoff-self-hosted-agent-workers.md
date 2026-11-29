# Self-hosted deployment of one AgentWorker per Agent

**Date** 2026-11-29  
**Focus** Write the canonical MOR Linear spec for self-hosted `zerospin deploy` with one independently deployed AgentWorker per Agent.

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
9. The self-hosted SystemWorker and greenfield Cloud Instance dispatcher own the private projection lookup. AggregateVersionChain supplies the full subscriber key and page. The route awaits the exact AggregateAgentVersionRepo reply, including for declared observer-only versions.
10. Confirmed withdrawal of an Agent version from the current accepted SystemSpec ends its subscription without advancing its cursor over undelivered pages. Temporary unavailability preserves the cursor for retry.

## Remaining

1. Create or update one canonical MOR issue. Include the underlying calls, intended file changes, and verification criteria. Return the issue link.
2. Sketch the calls that build each Agent module and reach registered Nodes processing removal. Compare the proposed flow with Cloud at each divergence.
3. Verify through Shopping scenarios covering first deploy, purchases replacement with reservations untouched, interrupted activation after acceptance, enrollment against a retained owner, lost projection reply, continued delivery to an observer-only version, and withdrawal with an undelivered page.

## Suggested skills

1. `$to-spec` for the canonical issue. Use `$grill-with-docs` if a remaining design choice requires Morgan’s judgment.
2. `$use-morgs32-wiki-patterns` for repository conventions.

## Pointers

1. [Self-hosted deployment workflow](../architecture/SelfHostedDeployment.md)
2. [AgentWorker configuration and bindings](../../packages/cli/src/makeWranglerConfig.ts)
3. [AgentWorker preparation](../../packages/cli/src/deploy/utils/prepareAgentWorker.ts)
4. [Self-hosted CLI deployment](../../packages/cli/src/deploy/deployWranglerFn.ts)
5. [Related Agent release retirement work](MOR-532-handoff-agent-release-retirement.md)
