# Independent Agent releases and selected-row wakes

**Backend Agent amendment (2026-11-30).** MOR-536 supersedes this ADR's browser Agent session and observer provisions. Only the selected backend Agent executes. The Agent VersionRepo imports its owner’s resources. AgentWorker initializes the Agent VersionChain and enrolls delivery from the inclusive checkpoint. Its Agent Node starts from selected resources and a verified checkpoint. Browser session tickets authorize Actor connections. [MOR-536](https://linear.app/morganatwork/issue/MOR-536/compile-active-backend-agentworkers-with-vite-and-initialize-their)

**Date:** 2026-11-18

**Status:** Current. Revises the scheduling and projection decisions in [Plan 309](../archive/plans/309-plan-agent-command-callbacks-and-pending-wakes.md).

**Supersedes:** [ADR 022](022-owner-local-agents-and-explicit-node-selection.md).

**Preserves:** [ADR 023](023-flat-command-origins-and-claims-free-continuations.md) command authority and [ADR 026](026-owner-local-system-spec-definition-registries.md) owner-scoped portable registries.

## Decision

An independently declared Agent release binds one exact Aggregate or Service release using scalar owner
name/version, declares its selected view and ordinary contract grants, and owns
its callbacks. Its commands use the Agent's own identity. Owner releases register
supported contracts separately from invocation grants. Registering a contract
confers no System permission.

**Registration amendment (2026-12-18).** In `makeSystem`, each Aggregate or
Service registers a single release per Agent name in `agents`, alongside
`releases`. Each SystemSpec selects one Agent version for that owner and name.
The release already supplies both versions, so a separate selector would
duplicate the choice. Keep future releases in source until deployment. Replacing an Agent
leaves owner composition and history adoption independent. Portable Agent versions
remain immutable within the owner name and Agent name/version; each retains its
exact owner-release binding and projected model specs. System assembly validates
those views, wake rules and grants against the owner.

Agent selections use structured predicates over the declared view models and
fields. A relation predicate reads the related model’s selected rows. The
compiler rejects undeclared dependencies, cycles and opaque SQL such as
`where.RAW`. Each Agent release records `selectionSemantics: 'selected-rows'` in
its SystemSpec facts so the hash captures its selection semantics.
AggregateAgentVersionRepo and ServiceAgentVersionRepo compute selected deltas while materializing owner history. Agent Nodes install a snapshot, then compare named rule deadlines across each confirmed selected delta. Each rule supplies a deterministic deadline and a wake callback. The author declares the scheduling rule once for snapshot loading and subsequent changes.

The stable Agent Node Repo owns disposable model tables and selected rows,
processing position/hash, installation and initialization status, pending wakes,
producer progress, frozen command deliveries and unresolved optimistic inputs. It retains no
command execution history. Both Agent Node classes use `makeMigratableDORepo`.
The Agent runtime owns installation of each new selected version,
including rebuilding the selected view and abandoning outstanding deliveries
from the retired version.

Selected changes, checkpoint and affected wakes commit synchronously together. Agent Chains retain selected history
independently of projection and Node delivery acknowledgements.

**Wake amendment (2026-12-19).** [MOR-663](https://linear.app/morganatwork/issue/MOR-663)
makes a wake an opportunity to attempt a command. A ready Agent Node runs due
wakes from its committed schedule independently of selected delivery. Owner
publication can precede Agent publication, and waiting through any captured
position still allows a later command to race the wake. A cancellation applied
first prevents the callback. If the alarm wins, the contract must decide
eligibility at authoritative execution. A delivery gap can hide a new deadline
indefinitely while existing deadlines continue to fire.

The Node conditionally deletes the pending occurrence and runs its callback in the same transaction. Staging evaluates the granted ordinary contract on the optimistic selected view. Wake consumption, optimistic inputs and frozen deliveries commit atomically. An authored failure discards partial stages before `onFailure` runs. Admission acknowledgment retires only delivery. A matching confirmed command retires optimism, including on an empty selected delta.
If recovery succeeds, its effects commit and processing advances. If recovery
also fails, partial emissions are discarded and the wake remains pending.
Infrastructure failures and interruption roll back for retry.

Success consumes the occurrence even when the callback stages nothing. An
equal deadline preserves pending or consumed state. A changed timestamp or
a return from `null` schedules a fresh occurrence. Removal or a `null` deadline
cancels a pending wake.

Initialization only rebuilds pending wakes from a fresh selected snapshot. It
cannot emit commands or replay historical command callbacks. Removal or replacement permanently abandons outstanding command deliveries and
authored wakes. Each selected Agent version owns one continuous producer sequence.

`registerSystemSpecTx` retains the SystemSpec and sets `currentSystemSpecHash` in
one transaction. Keeping the same owner-scoped Agent version selected preserves
its sequence, including when initialization fails and is retried. Removing or
replacing it permanently retires that version. A later selection for the same
Agent must exceed every previously selected version.

**Activation amendment (2026-12-03, revised 2026-12-19).** [MOR-578](https://linear.app/morganatwork/issue/MOR-578)
separates catalog selection from command admission. Each installing Agent Node
commits its selected resources, verified checkpoint and derived wake schedule.
It subscribes directly to the Agent VersionChain from that checkpoint, rechecks
selection and calls `activateAgentVersion` on its AggregateChain or ServiceChain.
The Node records `ready` only after the activation reply. Until that
Chain commits activation, a valid in-flight push can still use the predecessor’s
exact accepted grant, even if its declaration was omitted. The owner release
must still support the contract. After activation even a covered retry from
the predecessor fails. First admission assigns the canonical command ID and
advances the producer checkpoint atomically. Repeating activation preserves progress.

Each Chain switches independently. Deployment waits for activation acknowledgements
from every affected Chain, including registered Aggregates with no previous Node.
With no successor, SystemRepo calls `retireAgentVersion` for the last selection.
That transaction fences earlier versions and prevents a delayed installation
from reopening admission. Previously admitted commands retain their execution
and replay paths. Cleanup of the exact former subscription can finish after
promotion.

Interrupted subscription or activation leaves deployment pending. Retry from
the committed checkpoint, preserving delivery acknowledgement and producer
progress. Fanout retries early delivery after readiness. A ready Node keeps
its durable subscription across eviction. This cutover requires fresh affected
storage because an earlier `ready` row could precede subscription.

A wake-rule error during installation persists `initializationFailed` and
pauses callbacks. Explicit `zerospin dev` or `zerospin deploy` retries against
a fresh view. Ordinary alarms and parent recovery leave that failure paused.
Every selected Agent is
initialized, including observation-only Agents and later-created Aggregate instances.
Studio displays Agent declarations and inspects Repo tables.

## Consequences

Agent-only replacement no longer forces a new owner materialization. Projection Repos replay owner operations independently for each Agent version. Pending-wake bookkeeping
replaces attempted-row markers and leaves business late-work and idempotency
policies with the application author.

Replacing an entry in the owner's `agents` map changes the installation.
Removing the entry retires it. Callback and helper changes
require a new authored Agent version, as in ADR 022. The CLI uses the ordinary
System Worker build.

During a redeploy, the System Worker and Agent Worker can switch versions at
different times. A changed Agent may briefly be unavailable and return a
retryable error until its new installation is available. This allows the two
Workers to activate independently while preserving the exact Agent release and
owner release selected for the installation.

A typed command reference supplies the exact command name and version under the
Agent’s owner binding. The Agent imports its payload type at compile time.
System assembly validates the grant and the owner contract supplies the runtime
codec.

SystemRepo rejects retained catalogs with Agents from earlier installation formats
before writes. This cutover preserves incompatible storage and its serving
runtime. Provider routing must keep that runtime serving when a candidate is
rejected. Catalog preflight also rejects retained Agent releases with
`selectionSemantics: 'owner-rows'` before writes. Authors declare a new Agent
release when they change its selection semantics.

Actor selection facts containing authored SQL use the `sql-selection-v2` encoding.
It distinguishes callback-scoped aliases from direct canonical table references
and records the SQL parameter encoding used by execution. Previously accepted Actor releases with such selections
are incompatible and are rejected before writes; they are not silently
reinterpreted. Ordinary declarative field filters and identity placeholders do
not receive this envelope. Identity placeholders with opaque custom SQL
encoders are rejected; normal default and canonical column encoders remain
supported.
