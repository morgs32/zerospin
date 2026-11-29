# Self-hosted deployment of one AgentWorker per Agent

**Date** 2026-11-29  
**Focus** Interview Morgan about refactoring self-hosted `zerospin deploy`.

## Goal

Design the self-hosted deployment flow for a System with two Agents. Each Agent gets its own independently deployed AgentWorker. Walk through the first deploy and a redeploy that changes only one Agent.

## Done

1. Morgan settled the deployment unit for both Cloud and self-hosted deployment. “AgentWorker” names the deployment. “Agent release” identifies the authored code. The [hosted decision](../../../zerospinner/wiki/handoffs/MOR-483-handoff-agent-command-admission.md#agreed-decisions) gives the rationale.
2. The [Cloud design](../../../cloud/README.md#review-cloud-and-self-hosted-deployment-together) records the standing instruction to pause and review each divergence. The Cloud bundle contains one compiled module per Agent.
3. Today's self-hosted CLI calls `prepareAgentWorker` to prepare one shared AgentWorker. Its `makeAgentWranglerConfig` derives one script name from the System Worker name, aliases the project configuration, and installs the Agent Durable Object bindings. The refactor is still at the design stage.

## Remaining

1. Trace which declaration identifies each Agent and which bindings and Durable Object namespaces the shared deployment owns today.
2. Sketch the underlying calls that build each Agent module, bind its dependencies and route requests to its AgentWorker. Compare the proposed flow with Cloud at each divergence.
3. Trace replacement and removal, including what a retry observes. Establish how existing Node and projection storage would be addressed before proposing any cutover.

## Suggested skills

1. `$grill-me` and `$grill-with-docs` for one material decision at a time, with a recommendation grounded in current source.
2. `$use-morgs32-wiki-patterns` for repository conventions.

## Pointers

1. [Self-hosted deployment workflow](../architecture/SelfHostedDeployment.md)
2. [AgentWorker configuration and bindings](../../packages/cli/src/makeWranglerConfig.ts)
3. [AgentWorker preparation](../../packages/cli/src/deploy/utils/prepareAgentWorker.ts)
4. [Self-hosted CLI deployment](../../packages/cli/src/deploy/deployWranglerFn.ts)
5. [Related Agent release retirement work](MOR-532-handoff-agent-release-retirement.md)

## Open decisions

1. Which parts of the Agent's identity should keep its self-hosted Worker name stable across a release replacement?
2. Which facts determine whether a redeploy stages a new Worker version for an unchanged Agent?
3. What should happen to state currently owned by the shared Worker at cutover? Storage resets require explicit authorization.
