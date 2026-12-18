# Identity and SystemRepo ownership

Do not hide tuple semantics behind loose labels such as "authenticated aggregate target." When discussing a target, identity, key, tuple, or scope, enumerate its exact fields at first use and state which boundary supplies each field (for example: identity result, admission check, caller-owned namespace, capability binding, or persistence). Do not call an admitted or caller-selected field authenticated merely because it travels beside authenticated fields. If the same tuple needs a stable discussion name and no canonical type exists, propose a named type with its exact shape and use sites, resolve the material naming decision through the shared `spec` workflow; do not re-approve a name or shape already requested or settled.

Use **SystemRepo**, not "controller," for the singleton `{ systemId }` Repo inspection, immutable authored-definition acceptance, session-ticket, and WebSocket-routing role. `DevWorker` and `ProductionWorker` are entrypoints that route to `SystemRepo(systemId)`. Authored browser configurations are session definitions; `IAggregateSession` and `IServiceSession` describe live instances. SystemRepo atomically accepts the complete SystemSpec and requires acceptance of the executing hash before child Repo activation. The self-hosted CLI coordinates preflight, staging, generation selection, drains, promotion and rollback. Each Repo owns its physical schema.

For `zerospin cloud deploy`, use `InstanceWorker.hostedDeployment`. Inspect the
complete declaration and builds before accepting an attempt. Recheck the serving
order at `begin`. At `commit`, SystemRepo registers the SystemSpec and immutable
Worker pins together. Wait for owner initialization and the affected Chains to
acknowledge Agent activation before recording a successful serving decision.
Use `receipt` to compare the original outcome with the current serving deployment.

Keep the separate [Service patch fixture](../../../packages/cli/tests/same-release-builds.spec.ts)
isolated. It uses `acceptServiceBuild` and `startServiceExecution` to assign a
build to a Service command. Cloud requires a new release for changed executable bytes.

## Agent definitions, views and execution owners

Register independent Agent releases in `system.aggregateAgents[aggregateName][agentName]`
or `system.serviceAgents[serviceName][agentName]`. Each registry declares its
releases and selects one `active` version. Every Agent release binds one exact
owner release. Commands carry `kind: 'agent'`, `agentName`, and `agentVersion`
within that owner context. Changing callbacks requires a new Agent version.
The selected AgentWorker runs the exact Agent and owner release pair. Each owner selects its canonical release for command-history adoption.

AggregateAgentVersionRepo/Chain identities retain `(systemId, aggregateName,
aggregateId, aggregateVersion, agentName, agentVersion)`; ServiceAgentVersionRepo/Chain retain
`(systemId, serviceName, serviceVersion, agentName, agentVersion)`. Version means owner release.
Repos own resources/checkpoints/complete pending publication; Chains own retained
selected history for their backend Agent Nodes. Actor private history and recovery remain separate.

AggregateAgentNodeRepo and ServiceAgentNodeRepo are unversioned MigratableDOs,
keyed by `(systemId, aggregateName, aggregateId, agentName)` and
`(systemId, serviceName, agentName)`. They own selected resources, applied agentVersion and owner
version/index/hash, current one-shot wake attempts and complete pending commands.
Their separate durable ownership requires local selected materialization.
Commit resource/checkpoint changes, wake reconciliation and frozen commands
synchronously together. A present checkpoint initializes index zero too.

Allocate a dense `pushIndex` in AggregateAgentNodeRepo or ServiceAgentNodeRepo
when freezing a delivery. Preserve the Agent, owner release, contract version
and payload. The receiving Chain assigns the canonical command ID on first
admission. Commit the admitted command and producer checkpoint together.
Check the locally active `agentVersion` even on a covered retry. Delete the
delivery only after a matching acknowledgement.

Keep catalog selection and local admission distinct. Commit selected rows,
checkpoint and wakes before calling `chain.activateAgentVersion(...)`. Resolve
fresh pushes against the exact accepted owner and Agent release selected by
the active producer, even if the serving declaration omits it. Recheck the
producer in the append transaction. Preserve its checkpoint on repeat activation.
For self-hosted removal, SystemRepo calls `chain.retireAgentVersion(...)`.
Cloud rejects replacement and removal during inspection. Producer changes
preserve previously admitted commands. Wait for all affected Chains before
reporting deployment success.
[Agent release lifecycle](../../adrs/029-independent-agent-command-callbacks.md)

Studio reads administrative declaration metadata and Repo tables. Agent execution reads selected resources from the bound backend Agent projection.

## Aggregate actor and agent fanout subscriber identity

AggregateVersionChain fixes `systemId`, `aggregateId`, `aggregateName` and the
evaluating `aggregateVersion`. Its `actorVersionChainFanoutSubscribers` table
stores only `actorName`, `userId` and `acknowledgedAggregateIndex`; the actor
pair is unique and all three columns are non-null. Validate incoming actorVersion
against the bound immutable Aggregate release before storing membership or
progress. Derive actorVersion from that release to reconstruct the complete
AggregateActorVersionRepo key with the pair and bound Chain owner. Preserve the verified userId
and full owner-qualified identity at RPC boundaries; do not store a full Repo
name, opaque packed identity, hash or synthetic ID in this actor table.

`agentVersionChainFanoutSubscribers` stores only `agentName`, `agentVersion` and
`acknowledgedAggregateIndex`, unique by the agent name/version pair. Derive the complete receiving
AggregateAgentVersionRepo key from that name and the bound Chain owner. Service
Agent fanout similarly stores `agentName`, `agentVersion` and `acknowledgedServiceIndex` under the
bound Service release.

Each Agent Chain has one fixed Node Repo recipient. Its
`nodeDeliveryAcknowledgement` singleton retains only acknowledgement progress;
derive the recipient from the Chain identity. Enrollment and catch-up retain
public history across their gap. Acknowledgement advances delivery state without
deleting public history.

The shared queue binds named identity columns and Effect callbacks from complete
Repo keys to identity records and back. Use the same record for enrollment,
lookup, acknowledgement and SQL exclusion. Other queues bind their existing
single identity column through this same API. Each Aggregate subscriber table's
acknowledgement records what AggregateVersionChain knows the corresponding
AggregateActorVersionRepo or AggregateAgentVersionRepo committed. It can lag that
Repo's materialization head and does not establish publication to its Chain.
Queue RPCs retain `currentIndex`. An absent row is unenrolled, zero is enrolled
without an acknowledged command, and reaching the source tip does not remove
membership. This representation introduces no availability or retirement policy.

## Service actor fanout subscriber identity

ServiceVersionChain fixes `systemId`, `serviceName` and the evaluating
`serviceVersion`. Its `actorVersionRepoFanoutSubscribers` table stores exactly
nonnullable `actorName`, `userId` and `acknowledgedServiceIndex`, unique over
`(actorName, userId)`. The bound Service release fixes one actor version per
actor name: derive it only from `boundServiceRelease.actor[actorName].version`.
Use that exact version and this Chain's owner fields to reconstruct the complete
ServiceActorVersionRepo key; store no version, physical Repo name or packed identity.

Enrollment retains the complete incoming key, including `actorVersion`, and the
RPC's `currentIndex`. Validate every bound source field and compare that version
with the bound declaration before reducing identity to the stored actor pair.
A mismatch cannot alias valid membership or advance acknowledgement. The shared
queue matches both actor columns for upsert, acknowledgement, selection and
in-flight/failed exclusion. Missing authored code fails reconstruction without
deleting membership or advancing progress, leaving durable alarm retry armed;
this binding adds no availability filter or retirement policy.

Verified userId validation and exact source/actor/claims/producer privacy
remain with the receiving boundaries. Monotonic source acknowledgement can lag
ServiceActorVersionRepo's materialization head and does not establish its selected
publication to ServiceActorVersionChain. Caught-up rows remain enrolled. This
Service representation does not change Aggregate actor or agent identity models.
