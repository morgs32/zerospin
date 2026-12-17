# Agent release retirement and admission retries

**December 3 decision.** [MOR-578](https://linear.app/morganatwork/issue/MOR-578) settles the proposal below. The installing Node calls `activateAgentVersion` after its snapshot commits. Until activation commits, each Chain admits valid in-flight pushes under the predecessor’s accepted grant. SystemRepo calls `retireAgentVersion` for removal. Deployment waits for all affected Chains. See [Agent initialization and replacement](../architecture/server/AgentExecution.md#initialization-and-replacement).

2026-11-28 · Planning follow-up to [MOR-532](https://linear.app/morganatwork/issue/MOR-532).

**Decision recorded in [MOR-532](https://linear.app/morganatwork/issue/MOR-532).** Registration permanently retires a removed or replaced Agent version. The current SystemSpec hash identifies the selection after restart. Each Chain admits the prior version until its own producer transition commits. The notes below record the earlier proposal.

## November 29 review against independently deployed AgentWorkers

1. **Review goal.** Trace who calls the Chain when an AgentWorker is added, replaced, or removed under [MOR-535](https://linear.app/morganatwork/issue/MOR-535). Use local commits `b10e84d` (MOR-532) and `3a2dc3d` (MOR-535) and the current checkout. The [per-Agent deployment handoff](2026-11-29-handoff-self-hosted-agent-workers.md) records the earlier design.
2. **What changed since the discussion.** At `3a2dc3d` both Chains exposed `transitionAgentNodeProducer({ agentName, agentVersion, active })`. The Chain transaction preserves progress on a repeated activation and rejects reactivation of a locally retired version. On removal, `beginInstallation(db, removedAgentVersion)` persists the version and stopping status before the RPC. Review how deployment supplies that version and reaches the Node on retry. [Chain transaction](https://github.com/morgs32/zerospin/blob/3a2dc3d42f7760f189f1c7d679088e99473bbe0c/packages/system-worker/src/agentNodeProducer/transitionAgentNodeProducerTx.ts) · [Agent Node runtime](https://github.com/morgs32/zerospin/blob/3a2dc3d42f7760f189f1c7d679088e99473bbe0c/packages/agent-worker/src/runtime/makeAgentNodeRuntime.ts)
3. **Interface proposal to evaluate.** This conversation proposed `activateAgentVersion({ agentName, agentVersion })` and `retireAgentVersion({ agentName, agentVersion })`. Decide whether these calls clarify ownership and retry behavior in the deployed design. Morgan accepted the per-Chain admission cutoff. The method split remains a proposal. Browser Nodes have their own fixed binding per `nodeId` and resume through `registerNode()`.
4. **Walk through a redeploy with two Agents.** Follow the Agent that changes and verify what happens to the other Agent’s Worker and checkpoint. Trace an old push on either side of the local Chain transition, interrupted activation after registration, and removal with a lost Chain reply. Identify which AgentWorker or retained deployment can finish pending removal and which durable fact makes each retry safe. [Deployment plan](../../packages/cli/src/deploy/utils/planAgentWorkers.ts) · [Deployment workflow](../architecture/SelfHostedDeployment.md)
5. **Review deliverable.** Use `$codebase-design` to give Morgan a source-linked verdict on the proposed interface. Identify guarantees already implemented, concrete gaps, and the smallest warranted change. Distinguish source or test evidence from live deployment verification.

## Original goal

Decide whether retiring an active Agent release should permanently close its command sequence. MOR-532 currently requires the Agent generation fence. Replacing it with `agentVersion` would change the release lifecycle and needs an explicit decision.

## Findings

1. Today the stable Agent Node increments its persisted `generation` when its installation binding changes. Removing and re-adding the same release starts a fresh producer sequence. The owner Chain checks the generation before acknowledging even an already covered position. Without that check, a delayed push 1 from the old installation could consume push 1 from the new one. The producer epoch has external precedent. Allowing same-version reactivation was a Zerospin design choice. The original removal proposal would have drained outstanding deliveries and continued the existing sequence. [Agent Node transaction](../../packages/agent-worker/src/runtime/makeAgentNodeRuntime.ts#L125) · [Producer research](../research/producer-sequence-archive-routing.md#primary-prior-art-what-it-establishes) · [Removal proposal](../research/agent-node-removal.md#superseded-proposal-for-one-edit-removal) · [ADR 029](../adrs/029-independent-agent-command-callbacks.md#decision)
2. Wrangler promotes the System Worker to 100% traffic, verifies its embedded SystemSpec, calls `acceptSystemSpec()`, waits for the expected SystemRepo version, activates the Agent Worker, then calls `initialize()`. Local development also accepts before initialization. SystemRepo retains one complete accepted snapshot per distinct hash. The snapshots contain the selected Agent versions, and carry no promotion order or Agent initialization result. [Wrangler sequence](../../packages/cli/src/deploy/deployWranglerFn.ts#L227) · [Development sequence](../../packages/cli/src/dev/initializeDevelopmentSystem.ts#L18) · [Catalog transaction](../../packages/system-worker/src/SystemRepo/registerSystemSpec/registerSystemSpecTx.ts#L91) · [Selected Agent versions](../../packages/core/src/system/make/makeSystemSpec.ts#L162)
3. ZeroSpinner's hosted path separately records the Instance's active deployment ID. Its deployment artifact contains the SystemSpec. Scope any reliance on that record to the hosted path. [Activation record](../../../zerospinner/apps/zerospin/src/readActivationAuthorityV1.ts#L59) · [Deployment artifact](../../../zerospinner/apps/api/src/deploymentArtifacts/DeploymentArtifact.ts#L32)

## Proposed rule

1. Redeploying the active `serviceExpiry@1` resumes its push sequence. Removing it or selecting `@2` retires `@1`. Restoring its behavior later requires a higher release, even with identical code. Declaring an inactive release does not consume its version for activation.
2. Under this rule, evaluate `{ agentVersion, pushIndex }` for Agent Node deliveries. A retry and every activation or removal transition must still reject stale authority. Keep the browser's `{ nodeId, pushIndex }`. The shared index name and the release lifecycle are separate decisions.
3. Before adding per-Agent activation tables, try the incumbent SystemSpec and the highest version previously **selected** for the owner-scoped Agent name across accepted specs. Allow the current selection to continue and allow a fresh higher version. After removal, reject reactivation at or below that historical maximum. This needs only the existing snapshots if catalog acceptance is the agreed point at which a selection counts as used and deployment preserves the correct incumbent through retries.

## Open decisions and remaining work

1. Confirm whether retirement is permanent and whether catalog acceptance consumes the version even if Agent initialization later fails. ADR 029 currently allows same-version re-addition. If confirmed, decide how to update the governing ADR and scope the change alongside MOR-532.
2. Trace interrupted promotion, repeated acceptance of an old spec hash, stale removal after a newer version is active, and local development restart. Establish how preflight identifies the prior selection, especially once a candidate already serves traffic. A check against the candidate as its own incumbent could accidentally allow reactivation.
3. Keep the existing MOR-532 verification and ServiceChain storage preflight work tracked on the issue. This conversation traced source and deployment order. The version-based alternative has not been implemented or exercised.

## Suggested skills

1. `$codebase-design` to compare the release-based interface with the current installation lifecycle.
2. `$to-spec` to capture the agreed rule and the deployment evidence needed to verify it.
