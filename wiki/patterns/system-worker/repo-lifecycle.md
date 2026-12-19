# Repo schema, activation, and recovery

**Model tables store rows, resource boundaries carry full identity.** Each Model's
canonical table stores authored attributes plus id/createdAt/updatedAt. Its
propertiesShape, resourceJsonCodec and published specification still describe full
resource envelopes containing modelName/version. Use existing model/table codecs
to validate full incoming identity before row writes and reconstruct it for
selection/snapshot export and inverse resources. SQL query fields and indexes
refer only to stored columns. This common format applies to source/projection
Repos, Nodes, replicas and optimistic databases; do not add an authoring policy,
per-owner runtime binding or parallel query facade. Plan 236 requires empty
affected persistent storage and keeps verification deferred.

**Migratable Repos have a local framework migration ledger.** Use `makeMigratableDORepo` for Repos that apply ordered SQL migrations. Fresh storage provisions the resolved current graph and stamps baseline zero and the declared history atomically, without replaying historical ALTER statements. The `applied_migrations` ledger stores exactly `migrationId` and `definitionChecksum`, retaining an exact ordered prefix of supported immutable history. Baseline ID is zero; positive authored IDs are safe, strictly increasing integers with valid gaps. The SHA-256 definition checksum binds the exact `[id, name, sqlStatements]` tuple, including the authored name without persisting its duplicate. The constant baseline checksum does not fingerprint the physical schema or data; validate the current graph separately. The ledger records represented history without an application or commit timestamp. Apply only pending up migrations, each with its stamp and complete ledger check in one synchronous transaction; after the final stamp, verify the full current physical graph before committing. Verification refuses views, triggers and undeclared column collations and never creates missing tables or indexes. Confirm provisioning and each committed migration with `storage.sync()` before the next step; later constructor failure must preserve confirmed history. Migration failure blocks recovery and alarms; a corrective migration advances the schema. Initial fixed storage without a ledger requires empty storage, including view-only storage. The old four-column ledger is incompatible and requires empty affected storage; do not adopt, translate or automatically reset it. Authored release/model/contract versions remain immutable; contract payload `up`/`down` adapters are separate. Do not add global system versions, CLI migration generation, or separate Worker routing for this local lifecycle.

**Agent Node Repos use `makeMigratableDORepo`.** Both Agent Node classes retain a stable physical identity across installations. On first use the constructor provisions the operational tables and stamps the migration baseline. On later activations it validates those tables together with the installed model table definitions. The Agent runtime replaces the installed model tables within its synchronous snapshot or stop transaction. The former installation's pending deliveries and wakes belong to that transaction.

**Each Durable Object has one physical alarm.** `makeDORepo` owns `repoAlarms`
and dispatches attached operations through the configured runtime. A concrete Repo
attaches `makeRecoveryRegistry(this.repoAlarms)` before its queues and
`makeWakeRegistry(this.repoAlarms)` before its Agent runtime wherever needed.
Registration is inert. PartyServer invokes the same base `onAlarm` hook after
its own initialization.

Finish remote validation before acquiring the scheduling permit. Wrap each
synchronous producer transaction in `repoAlarms.commitWithRecovery`. The Repo
awaits `storage.setAlarm(Date.now())` before the transaction. If arming fails,
skip the commit. A rollback can leave an empty pass. Only the alarm retires
recovery. Under the same permit it protects the next pass and checks durable
cursors, pending rows, live deliveries, cooldowns and Agent deadlines.
Outside the permit, start independent eligible drains with `ctx.waitUntil`,
skip busy drains, and leave an earlier business deadline intact. A successful
drain checks again for newer work. A failed queue waits one second before
another attempt. Eviction can discard the in-memory cooldown.

WakeRegistry owns named Agent passes and synchronous durable next-wake readers.
Establish a one-second retry alarm before invoking readers or executing passes;
reader failure must leave durable protection intact. Capture the applied owner
version, selected resources and attempt markers in one local transaction, deriving
deadlines only under the matching definition pin. Preserve pending-delivery retries
independently. Successful reconciliation arms the earliest required alarm or removes
temporary protection when no work remains. Failed/interrupted passes remain
recoverable; overdue failures retry after one second without an immediate loop.
Agent passes catch up and recheck current eligibility/time before freezing commands.
Do not extend RecoveryRegistry with business deadlines.

SANR/AANR persist only attemptedAgentWakes(behaviorKey, resourceId), required and
unique together. Derive nullable deadlines from selected rows and exact applied
behaviors; store no deadline copy, false marker or unattempted row. Validate every
scheduled selected row before baseline commit or page acknowledgement,
even when its marker exists. Insert a due marker and freeze complete command input
in the same synchronous transaction. Preserve matching markers across null deadlines
and owner-pin replacement; prune exited pairs without deleting pending delivery.

**Configure execution once.** For a co-located Worker, `makeConfig({ system,
systemId })` prepares the authored System and framework services in
`config.managedRuntime`. For a release Worker, the factory prepares the host
runtime with that release's declarations and compiled grants. Both paths
acquire each release's authored Layer lazily and reuse it within the isolate.
Procedures obtain definitions with `yield* System`. Orchestration, queues,
session helpers, and `makeMigratableDORepo` receive the host runtime from the
entrypoint. Synchronous evaluation and SQL owners preserve invocation services,
capture a completed Exit, and classify native suspension before re-entering the
Effect failure channel.

**Both constructors share the Durable Object activation gate.** Production classes pass
`repoType` and their SystemSpec identity. Release Workers pass the CLI-compiled
hash and System ID. Co-located classes pass the authored System to compute its
hash. After parsing the physical name, the factory checks its configured system ID and
resolves its configured database definition without reading storage. Resource
materializers and Agent views retain their exact authored-code requirements;
fixed VersionChain and Actor Chain history schemas do not require the old release
to remain registered.
Inside the constructor gate, it derives the actual configured SystemSpec hash and
calls `SystemRepo.registerRepo({ registration, systemSpecHash })` before local SQL,
migration, bootstrap or subscriptions. Strict hash validation and accepted
whole-snapshot membership precede metadata writes. Registration cannot accept a
new snapshot. Every child, including AggregateChain, records physical metadata
through this ordinary operation. AggregateChain separately awaits
`SystemRepo.registerAggregate({ aggregateName, aggregateId })` first during
`onRepoStartup`, after durable local initialization and before release enrollment. That idempotent membership insert commits independently. Failure
prevents activation completion while physical registration remains committed;
the next addressed activation retries both operations. Discovery omits the
Aggregate during the gap and does not trigger repair. Membership may survive a
later activation failure, so neither catalogue proves completed activation.
Preserve AggregateChain's existing Agent initialization recovery for identities
missed by SystemRepo's concurrent catalogue scan. SystemRepo is
exempt from self-registration so initial acceptance can run. The factory does not
import application config; standalone consumers omit system registration and
provide their own namespace bindings. Normalize absent bootstrap to `null`, write no marker without a callback, and confirm successful bootstrap SQL and its marker with `storage.sync()` before fallible activation. Override `onRepoStartup()` for per-activation preparation after durable schema/bootstrap and before completing the constructor concurrency block. `awaitStartup()` explicitly wakes a Repo through that gate; do not expose an initialization Promise. Both Chains arm recovery before enrolling releases. Pin the compaction floor for each new branch, capture the admitted position for each new rebuild and preserve dormant cursors. VersionRepo activation awaits local `catchupMaterialization` through the existing replay subscriber’s `.catchup()`. Agent projections import their owner release’s resource pages and enroll from the inclusive checkpoint. A fresh Actor projection imports its own release’s resource pages and durably enrolls from the inclusive checkpoint. Subsequent cold activation drains pending Actor publication and catches up through a captured published prefix without overwriting the subscriber acknowledgement. Do not hold an execution permit or SQL transaction across subscriber RPCs. Source-bound capabilities validate exact owner identity and retained projection progress. Finish source-tip validation before committing fanout enrollment under the Repo scheduling permit.

**Wait for hosted readiness.** At verified catalog acceptance, persist the
attempt ID, acceptance order and each affected Service’s outstanding work with
the selected hash. Carry forward unfinished omissions when a newer selection
supersedes an attempt. `SystemRepo.initializeOwners` sends complete membership
to `ServiceChain.enrollServiceReleases` even when the Chain is warm. The Chain
commits the highest order, membership, initialization checkpoints and branch
floors together. Ignore stale orders, acknowledge exact retries and reject
conflicting requests with the same order. Omitted releases stop ordinary replay.
Keep unfinished branch imports recoverable until their acknowledgement releases
the floor.

After every affected Chain replies with the correct attempt and order,
wait for `ServiceVersionRepo.awaitStartup()` on newly enrolled releases.
Include required imports and the finalized prefix captured at startup.
Later replay proceeds independently. Preserve existing Aggregate initialization
and affected Chains’ post-snapshot Agent activation acknowledgements. Keep the
previous deployment serving until `SystemRepo.hostedDeployment` verifies the
attempt, order, selected hash and pins and records the new serving decision.
Self-hosted ServiceChains read their Worker’s static declaration at startup.

**Accept the whole SystemSpec once.** SystemRepo retains complete immutable
snapshots in `acceptedSystemSpecs`, with unique `hash` and typed JSON `spec`.
Strictly decode the supplied candidate and recompute its hash before retention;
the supplying candidate and SystemRepo's executing Cloudflare Worker versions may
differ. Under the SystemRepo input gate, compare immutable owner-scoped versions
with every retained snapshot. A changed selection arms owner recovery before one
synchronous transaction writes the accepted snapshot, current hash, version-scoped
retirements and pending owner initialization. Conflicts leave the catalog intact.
Equal hashes are idempotent. Omitted versions remain
protected by older snapshots. Collect complete model, Contract, Actor and Agent
facts from owner-local `modelVersions`, `contractVersions`, `actorVersions` and
`agentVersions`. Their immutable identities use Aggregate/Service namespace,
owner name, declaration name and exact version, excluding enclosing release
version. Compare release binding inventories separately. Model references resolve
inside the same owner; Actor exposed-model projections remain inline and exact.
These are internal checks during whole-SystemSpec acceptance; persist no separate
component approval records, identity envelopes or second index. Owner-scoped Node
selections may change between snapshots without redefining a versioned declaration.

**Finalize the runtime lineage before compiling its spec.** Successful `makeSystem`
validation finalizes every participating contract node reachable through runtime
`previous` and `next`. Build upgrades first; extending that shared graph afterward
is refused. Reusing a finalized graph remains valid. Factory-owned release and
Agent `.spec` snapshots remain detached and immutable. `makeSystemSpec` separately
compiles each owner's `releases` and complete `contractVersions`, including source,
intermediate and descendant codecs omitted from current release bindings. Each
version has its own singular payload, claims, failure/result, model, operation and
external response facts; portable specs contain no lineage or property-history
maps. Exact release bindings alone support new commands. Normalize and validate
portable JSON, canonicalize object keys without changing array order, compute
SHA-256 excluding `.hash`, then freeze the complete snapshot plus its hash.
Executable codec transforms, guards, programs and adapters are not fingerprinted.

**Startup and ticket issuance check the actual compiled hash.** Child startup
requires its configured SystemSpec hash to be accepted before local SQL. It sends
no scoped metadata and performs no structural re-comparison. Preserve required
declaration/retirement refusals in their owning materialization, admission,
connection-capability and removed-Node frozen-delivery lookups. Retained Actor
history reads and Archive recovery remain available after release deregistration;
new and hibernated socket authority still requires its current exact declaration.
SystemRepo has no self-registration prerequisite. Ticket issuance
locally checks SystemRepo's own executing compiled hash after ordinary session
validation, not a browser-supplied hash. Keep exact release/Actor/Agent/session
bindings, claims and identity checks, plus ticket family/expiry/one-use behavior.
Spending a retained ticket does no fresh acceptance check. Replay adds no
comparison RPC: retain source/intermediate payload validation, recorded authority,
history hashes and exact-model operation decoding. The snapshot storage/spec
cutover requires empty affected storage, including SystemRepo.acceptedSystemSpecs
when mandatory SystemSpec metadata changes its stored JSON codec, without compatibility readers,
translation migrations or automatic resets; resetting storage needs explicit
authorization. No async resolver belongs inside synchronous execution/admission
transactions.

A hosted Service release can receive `ZEROSPIN_HOSTED_RELEASE_RPC` from
the platform. On cold startup, including an alarm wake, its ServiceVersionRepo,
ServiceVersionChain and ServiceVersionArchive call
`getReleaseRpc().registerRepo({ repoType, repoName, tableNames })`. The issuer
binds the accepted spec hash, Instance and Service release, and verifies each
physical name, including the archive's first Service index. An independent
projection receives only its own registration and finalized replay authority.

ServiceChain sends its complete pending admitted command to the addressed
ServiceVersionRepo. A retry compares those same immutable input fields against
the locally committed or published command before returning its recorded result.
ServiceChain checks the returned command against its retained input before
finalizing the outcome and recording outgoing work.
`ServiceVersionRepo.awaitEvaluatedCommand` calls `executeCommandsThrough(serviceIndex)` before replaying to the index
and reading its pending or published outcome. Finalized replay reads the
captured prefix with `readReplayPage(afterIndex, maxIndex)`. When an older
release's input needs adapting, `prepareServiceReplayInput(serviceIndex, commandId)`
uses the receiving release fixed by the issuer. Each capability is used and
disposed within one event. The Instance SystemRepo and ServiceChain namespaces
stay on the platform.

**Submission permission belongs at trusted ingress.** Actor authentication,
authorization and session capabilities establish the permitted contracts and
exact claims, owner and Node binding. Agent Node Repos submit their compiled
contracts with the original Agent identity on every attempt. AggregateChain
and ServiceChain resolve ordinary contracts through the enclosing release,
decode the exact payload version and enforce command kind, producer fields,
claims requirements and order. Fresh admission checks the exact Actor, Agent
or System command grant. Recorded System and Agent producer checkpoints
recover covered positions before fresh declaration checks.

For every protected Actor push, including a retry, `admitFromAggregateNode`
checks the producer's `grantId` and calls `getSessionGrant` before
`isNextNodePushIndex`. The admission transaction rechecks the binding and
current grant before acknowledging a covered position or appending a command.
`AggregateVersionRepo.finalizeCommand` checks access again for a fresh
original after predecessor replay. Keep that check under the local execution
permit and outside the write transaction. Recovery of a committed original
returns its evaluated command without checking current access. Replay uses
the recorded access refusal when present.

Do not reconstruct lifetime arbitrary-ID lookup from a pruned local command table. External observation uses the originating release's exact external registration and pending-work authority. VersionRepos still resolve Actor-aware execution contracts, interpret complete claims and run guards. Declaration lookup inside admission and execution transactions stays synchronous.

**Activation owns VersionRepo materialization.** Await the real local `catchupMaterialization` inside the existing constructor gate. An Aggregate branch reads its predecessor’s resource pages even when the floor is zero. It installs the final checkpoint before requesting history verification and acknowledgement. An Aggregate rebuild first initializes through the admitted position saved at enrollment. It can wake original delivery and wait for finalization through that position. For ordinary startup replay, capture one finalized source prefix through the first replay page and commit through that fixed position. Preserve a local execution checkpoint ahead of that source prefix. Every producer arms the Repo alarm before its commit, including publication and external operations. Aggregate replay acknowledgement proves VersionChain publication even during startup catch-up. Service replay acknowledgement reports local materialization. The stable ServiceChain reads the selected ServiceVersionChain’s published position before adopting history or pruning. Outside the Aggregate proof, startup does not wait for background publication, projection fanout or external requests, or call its own Repo through an RPC stub. VersionRepo replay commits each command independently, so interrupted later pages preserve earlier resource/checkpoint/output commits. The prefix bounds history followed. Initialization must fail if catch-up fails.

Ordinary queries and snapshots read committed local state after activation.
Protected Aggregate authorization, `checkSessionAccess` and each named
Aggregate API read catch up through a freshly captured finalized prefix.
These reads leave pending originals to normal execution. Preserve original
N's predecessor replay through N-1 and explicit command-result waits.

**Aggregate and Service ownership separate retention from pending delivery.** AggregateVersionRepo
commits resources, its minimal materialization head (`materializationHead` in both AggregateVersionRepo and ServiceVersionRepo) and complete history publication
together. Original finalization returns the full admitted `IEvaluatedAggregateCommand` with canonical
`id`, ordered operations and `outcome: { result, finalizedAt }`;
AggregateChain retains the original outcome and complete pending external requests
synchronously before later original delivery. AggregateVersionArchive retains
immutable evaluated commands. AggregateVersionChain routes through the Archive
directory and publishes its head once the whole page is durable. Actor and Agent
queues read through that head and advance independent subscriber cursors.
AggregateVersionRepo retains the pending page until publication acknowledgement.
AggregateVersionChain actor membership stores exactly actorName, userId and
acknowledgedAggregateIndex, with a unique actor pair. It validates incoming
actorVersion against the bound immutable Aggregate release and derives that
version when reconstructing AggregateActorVersionRepo's full key. Agent
membership stores agentName, agentVersion and acknowledgedAggregateIndex, unique
over the Agent name/version pair; the bound owner release and pair reconstruct
AggregateAgentVersionRepo's full key. Neither subscriber table stores a complete Repo name or packed replacement ID.
The shared queue uses named identity columns and Effect key/identity conversions
for all owners; other physical subscriber schemas stay unchanged. Atomic enrollment
and receipt updates match the full identity and never rewind source acknowledgement.
Caught-up rows retain membership. Each source acknowledgement remains distinct
from its AggregateActorVersionRepo or AggregateAgentVersionRepo materialization
and corresponding Chain publication; no availability, expiry or retirement policy
is introduced. Queue RPCs retain `currentIndex`.
Projection
Repos commit resources, progress and complete selected publication together; AggregateActorVersionRepo
and AggregateAgentVersionRepo use materializationHead with singletonId, aggregateIndex
and dispositionChainHash in singleton slot 1. Their
Chains commit immutable projected history before acknowledging publication. Arm
the Repo alarm before each producer commit. Delete each pending message
only after its own receiver commits. Recover duplicate finalization from a pending
evaluated-command publication or permanent AggregateVersionChain history, without reevaluation.

Bound each AggregateActorVersionRepo/ServiceActorVersionRepo pending selected
publication outbox at 64 positions in its projection transaction, before model,
checkpoint or pending-output changes. Count genuinely new positions; committed
repeats consume no capacity. Drain already-committed pending output through the
captured materialization head before Actor Repo activation catch-up/subscription,
without a SQL transaction or resource permit across publication RPCs. Preserve
Agent materialization behavior. On the owner's specific pending-capacity refusal,
drain prior output through its captured committed head outside SQL and retry the
same page once; preserve the original capacity failure if delivery fails. Leave
a second capacity race to source recovery, and keep successful first-attempt
acknowledgements independent of their own outgoing publication. Actor Chain publication acknowledgement uses its
local durable logical head to prove covered positions, trusting its bound
producer's frozen publication. Ignore changed covered retries without Archive
reads or rebroadcast; physical Archive append still compares the complete
public/private pair exactly.

For both Chains use `recordOriginalCommandOutcomeTx` under
`commitWithRecovery` to retain the original `outcome`, advance finalized progress
and freeze follow-on work atomically. Notify Aggregate finalization waiters
after commit. Use `drain(throughIndex)` for an explicit acknowledgement wait.
Return as soon as a committed acknowledgement covers that prefix. Fail only
uncovered waiters when delivery fails. A later caller checks coverage first,
then receives the saved failure during cooldown if still uncovered.
Each Durable Object outbox makes one transport attempt per delivery.

ServiceVersionRepo and ServiceActorVersionRepo have the corresponding resource,
materializationHead (singletonId, serviceIndex, dispositionChainHash in slot 1) and complete-message responsibilities; ServiceVersionChain and
ServiceActorVersionChain retain complete `commands`/selected history respectively.
ServiceVersionChain's logical actorVersionRepoFanout reads the same local/Archive
history for delivery and catch-up. Projection acknowledgement advances only
subscriber progress; there is no physical fanout payload copy or backfill.
ServiceVersionChain may relocate covered local rows into ServiceVersionArchive
after its independent Archive acknowledgement. The shared fanout factory has one
required logical history reader and an optional synchronous acknowledgement
callback. Archive owners use it to advance their cursor and prune local copies
in the same transaction. AggregateChain uses the same callback to compact finalized commands after each
release owed the position acknowledges and a retained acknowledgement proves
publication. A pending branch pins compaction. The first position owed to an initialized release follows its verified branch checkpoint or its fixed rebuild watermark.
ServiceChain checks the selected ServiceVersionChain's published progress
before adopting its prefix or pruning commands. A materialization acknowledgement
can precede publication. See
[Version Chain Archives](../../architecture/server/VersionChainArchives.md) and
[Canonical History Handoff](../../architecture/server/CanonicalHistoryHandoff.md). Keep receiver transactions separate from the sending Repo’s alarm and acknowledgement transaction.
ServiceVersionChain actor membership stores exactly nonnullable actorName, userId
and acknowledgedServiceIndex, with a unique actor pair. Its exact bound Service
release supplies actor[actorName].version for receiving-key reconstruction. Keep
the supplied actorVersion in the complete enrollment key and reject a mismatch
before reducing identity or mutating membership/progress. The RPC cursor remains
currentIndex. Missing authored actor code fails delivery while retaining the row
and acknowledgement for durable alarm retry; do not filter unavailable members or
delete caught-up rows. Source acknowledgement remains distinct from the receiving
materialization head and selected Chain publication. Exact source, userId and
producer/privacy checks remain at the receiving boundaries.
Service original finalization returns its complete committed IEvaluatedServiceCommand,
including full admitted input, canonical id and original serviceVersion,
serviceIndex, outcome, dispositionChainHash and ordered operations;
ServiceChain atomically retains only its first nullable `commands.outcome` and complete
pending external requests. It retains no original-output table, operation history or
disposition hash. Compare exact retained outcome before request insertion on repeat;
ServiceVersionChain owns whole-output equality and release-local hash validation.
ServiceChain commits each frozen external assignment with its parent’s outcome.
Include externalCommandId, external contract name and version, payload,
parentServiceIndex, serviceVersion and the next contiguous enqueueIndex for that
release. Equal retained outcomes return before assignment. Keep the assignment
in `externalOperationOutbox` until ServiceVersionRepo acknowledges enqueue.
Advance `acknowledgedEnqueueIndex` and delete covered assignments together.
`pendingExternalOperations` remains until continuation admission, which can
precede the enqueue reply.

ServiceVersionRepo records the external outcome, then stores the ordinary
continuation and any payload construction failure before calling
ServiceChain.admitExternalContinuation. Recover each invocation from its
durable phase. Keep a conflicting submission available for inspection. Exact
redelivery recovers the original serviceIndex from retained or published
history. The executor clears its pending delivery after acknowledgement.
ServiceChain evaluates the admitted continuation and retains its own outcome.
The Chain alarm discovers the next contiguous assignment per release from durable progress, including after eviction before dispatch.

Service output uses one ordered model/command/external `operations` union, deriving
repeated member context from parent command ID/Origin and the bound executing release.
Keep exact versions, stable external IDs and sparse authored `operationIndex`. Preserve the activation-owned fixed finalized prefix and
alarm protection for publication and external assignments when changing owners.
RPC, source proof, catch-up and publication remain outside
synchronous transactions and execution permits. Capture snapshot resources/checkpoint
N locally, then validate publication through exactly N. Only Actor snapshots read private producer completion; Agent snapshots contain the coherent public graph/checkpoint.

AggregateVersionRepo and ServiceVersionRepo each sample one logical `finalizedAt`
inside materialization after authority/input/progress checks and reuse it for source
model writes, Success or retained Failure and projection model application. Selected
history retains no redundant timestamp column; resource times already arrive in its
delta. Complete pending-publication or VersionChain `commands` recovery preserves
`outcome.finalizedAt` without reevaluation or a second time sample.
`externalOutcome.recordedAt` remains the first external observation time.

AgentVersionRepos/Chains resolve their exact enclosing release and Agent identity.
AggregateAgentNodeRepo and ServiceAgentNodeRepo register under the current
SystemSpec hash and its exact installation binding. An omitted binding lets
the Node record removal and abandon outstanding deliveries. Each Chain checks
its locally installed Agent version before acknowledging a push. Observation
and owner-history subscription remain independent of Node selection.
[ADR 029](../../adrs/029-independent-agent-command-callbacks.md) describes the
registration and local admission cutoffs.

## Check deployment compatibility before writes

Treat an incompatible push as an ordinary rejection. Check retained storage
through the serving runtime's read-only inspection path or validate an isolated
copy against the candidate. Report the incompatible storage condition or the
owner, declaration, and version that conflict. On rejection, preserve serving
traffic, tables, migration history, and accepted rows. Candidate acceptance
before promotion does not establish this guarantee if contacting the candidate
can first activate a live Durable Object and write its schema or ledger.

Before deployment, `SystemApi.preflightDeployment` asks `SystemRepo` whether
Actor projection storage uses verified user IDs. An unmarked catalog qualifies
only when it has no retained Aggregate or Service declarations or affected
Repo, Chain, or Archive registrations. A retained owner release can still open
an Actor projection after preflight. The CLI requires the serving deployment
to attest this layout. `SystemRepo` repeats the check before provisioning its
own schema and records the storage marker at the write boundary.

Service and Aggregate command histories preserve the original continuation command
and its payloadFailure through publication and compaction. Before staging or
resuming promotion, the CLI compares the serving `SystemApi.preflightDeployment`
response’s `storageLayout` to `SYSTEM_WORKER_STORAGE_LAYOUT`.
The development CLI checks the selected history’s layout and obtains the same
attestation from its isolated SystemRepo snapshot before opening serving Workers.
SystemRepo checks its durable layout marker before provisioning. An unmarked catalog
qualifies only if retained specs have no owners and there are no AggregateChain,
ServiceChain, AgentNode, VersionRepo, VersionChain or VersionArchive registrations.
A previously declared owner can open its first Chain after preflight.
Before assigning traffic, the CLI reads the actual staged SystemWorker version's
`ZEROSPIN_STORAGE_LAYOUT` binding. The generated entrypoint requires the
matching framework layout. Promotion recovery checks the same version binding
even when the candidate and serving SystemSpec hashes match.
A populated catalog also needs its durable current SystemSpec hash.

The `per-user-actor-grants-v1` layout requires empty affected storage.
`AggregateChain` keeps one current grant per Actor and user. Evaluated
Aggregate commands no longer carry access changes. Reject the previous
layout even when a retained Aggregate declaration has no registered Chain.
On a matching layout, `SystemRepo.preflightDeployment` still checks the
Actor's `sessionAccess` declaration against every retained Actor version
with the same owner, name and version before accepting a candidate.

Reject incompatible retained recorded command mappings and pending owner
initialization records before writing any candidate state. Each destination
Chain now retains one checkpoint per source Chain. Old unordered mappings
cannot establish ordered delivery.

For a SystemSpec format migration, use the raw-byte digest to verify the exact
source row reviewed for conversion and the exact text copied to provenance.
Evaluate compatibility by comparing the historical immutable declaration facts
with the candidate in a common format. The candidate's JSON can differ from
the original bytes, for example when the schema represents the same declaration
with version references. Recheck the reviewed source at the write boundary
under the migration's transaction or write fence so the preflight cannot go
stale. Recovery concerns failures after a committed change and cannot substitute
for a read-only compatibility check.

For the Plan 296 catalog conversion, `SystemApi.acceptSystemSpec` compares the
candidate to the reviewed baseline before calling SystemRepo. When SystemRepo
starts, it verifies the stored row hash, raw SHA-256, and registration
preconditions before schema provisioning or a ledger write. Normal acceptance
and migration preflight share the immutable declaration check. A version
conflict identifies the owner, declaration, version, and retained SystemSpec
hash. A source digest mismatch reports the expected and actual SHA-256.
The catalog transaction rechecks the source and copies the original SQLite
text into provenance. See [Plan 296](../../archive/plans/296-plan-qrk-systemrepo-catalog-migration.md#follow-up-preflight-before-durable-writes).
