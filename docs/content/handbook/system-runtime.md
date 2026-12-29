---
title: How a System starts and recovers
description: Follow an authored System through deployment, catalog acceptance, Repo activation and recovery after interruption.
order: 17
---

## From declarations to an executable release

An **Instance** is a deployment of a System with its own data and bindings.
A release version identifies authored behavior. A Worker version identifies
deployed code. The same portable description can be produced by two builds
with different callback bodies, so a deployment needs both identities.

1. `makeSystem` checks declarations, release predecessors, commands, read
   dependencies, Actors, model ownership and Agents. After validation it
   finalizes the contract lineages the releases can reach.
2. `makeSystemSpec` projects those declarations into a portable snapshot.
   Each owner has its own version registries. A release selects exact versions
   from that owner. The [snapshot hash](/handbook/releases-and-systems#accept-the-complete-systemspec)
   covers portable facts. Executable callbacks, credentials and Effect Layers
   stay out of the snapshot.
3. The CLI resolves named release imports. The framework SystemWorker
   routes calls and owns the catalog and Chains. An owner release Worker
   supplies its executable declarations and materialization. Each selected
   Agent has its own Worker. A **pin** binds a release to the deployed
   executable that must handle its work, including recovery.

## What deployment success means

**Development.** `devFn` loads the project, opens the development workspace
and starts the local runtime. `initializeDevelopmentSystem` acquires SystemApi,
calls `acceptSystemSpec` and then `initialize`. A listening process alone
does not establish readiness. Restarting normally reuses the local history.
A [seed program](/reference/cli#run-a-named-seed-program) runs separately
through SystemApi. Each submitted command has its own transaction, so a late
failure can leave earlier commands committed.

**Self-hosted.** `deployWranglerFn` reconciles saved bootstrap and traffic
records with the serving deployment. A first deployment establishes a
bootstrap Worker with public ingress closed. On an existing deployment,
`verifyServingSystem` calls `SystemApi.preflightDeployment` before preparing
new releases. After staging, the CLI repeats the check while the incumbent
still serves all traffic. An incompatible declaration or storage layout,
a changed serving version, or a change to the reviewed System identity,
current SystemSpec or accepted owner pins stops promotion.

The CLI saves those facts with the promotion record so it can check them
on retry. `verifySystemWorkerCandidate` checks the promoted version and
bindings before `acceptSystemSpec` passes the review to SystemRepo.
SystemRepo rechecks the reviewed selection and pins, schema, ledger,
layout markers and registrations inside the catalog write guard.
See [storage inspection](/guides/develop-and-deploy#inspect-storage-before-a-framework-rollout).

The CLI waits for SystemRepo to run that
version, activates the staged Agents and calls `initialize`. It rechecks
the serving deployment and Agents before reporting success. First deployment
also verifies public ingress. After interruption, retain the deployment
records and [resume from the same project](/guides/develop-and-deploy#deploy-the-backend-then-connect-the-frontend).
A traffic change can already have happened when readiness fails.

**Hosted.** `deployCloud` sends the snapshot and compiled modules with one
attempt ID. A transport retry uses the same bytes and ID. The CLI checks the
digest, waits for readiness and confirms that the resulting deployment ID
matches the one serving at the Instance. A repeated attempt can recover its
recorded outcome even if another deployment has since taken over.

In SystemRepo, `hostedDeployment` checks retained owner builds and Agent
selections before committing the catalog and exact pins. For each affected
Service, `initializeServices` sends the full release membership to
`ServiceChain.enrollServiceReleases`, including when the Chain is warm.
The Chain applies changes in **catalog commit order** and acknowledges
that order, the attempt ID and its acceptance order. A retry of the same
commit uses the same order. Each selected ServiceVersionRepo starting up
must reach its captured finalized prefix. Later commands cannot extend
that wait.

Only successful activation or reuse advances the serving decision in
**acceptance order**. If a newer attempt enrolls its Services and then
fails readiness, an earlier pending attempt can still commit a later
catalog and become the serving deployment.

## What the catalog commits

`SystemRepo.registerSystemSpec` decodes the supplied snapshot and recomputes
its hash. `prepareSystemSpecRegistration` compares immutable facts with prior
accepted snapshots and checks name reservations, Worker pins, executable
dependencies and Agent schedule declarations. Reusing a version with different facts
is a conflict even if an intervening deployment omitted it.

`registerSystemSpecTx` saves the new snapshot when needed, updates the current
hash, records Agent installations and retirements and marks owner initialization
pending. Losing the reply after commit leaves enough information to resume.
Repeating the current hash can retry a failed installation without creating
another snapshot. `initializeOwners` rechecks the selection after remote calls
and clears only the pending request it covered. See
[Agent initialization](/handbook/checkpointed-agent-initialization).

## Deliver an Actor selection

Several Services can [subscribe to the same Aggregate directory](/handbook/aggregates-and-services#subscribe-to-an-aggregate-selection). A Service Actor can select different rows for each subscribing Aggregate instance. The source VersionRepo identifies a selection by Actor name, Actor version and bound identity values. The subscription also identifies the System, both releases, the Aggregate instance and the namespace chosen by the consuming release. Both the source and the consuming Chain check the declared binding against their addresses.

### Enrollment and capture

The source VersionRepo arms its alarm before recording a new subscription at the selection’s current tip. A null acknowledgement means the subscriber still needs an initial input. Enrolling again preserves both enrollment and acknowledgement. The first delivery reads the complete current selection and its tip together, so a dormant source can supply existing rows, including inherited branch resources, without another write. The source stores no initial snapshot.

During command execution or first evaluation on replay, the VersionRepo compares the selected rows before and after all writes, including extensions. A related model can change which rows match. For each changed selection, one transaction commits the model changes, materialization progress, selection tip and one immutable delta containing all exposed upserts and deletions. The delta names the previous position of that selection. If Acme changes at 40 and 42 while Beacon changes at 41, Acme’s second delta names 40. Restoring an already evaluated command produces no new delta.

### Admission, cleanup and replay

One queue per source VersionRepo serves all its subscriptions. The sender closes the read transaction before calling `ServiceChain.admitAggregateSelection` or `AggregateChain.admitServiceSelection`. The Chain records the first initial input and its assigned command together, even for an empty selection at zero. If the reply for 42 is lost and a retry offers 43, the Chain returns the original assignment at 42. The sender then delivers delta 43. An identical delta retry returns the existing assignment. A conflict or missing predecessor stops that subscription.

The source acknowledges the admitted position and deletes pending deltas in one transaction. Each selection retains everything above its lowest subscriber acknowledgement, using the enrollment position for subscribers still awaiting an initial reply. A lagging subscriber can keep a delta available without blocking another subscriber’s progress.

The Repo alarm and `catchupSelection({ subscriber, binding })` use the same bounded sender. Each subscription has at most one delivery in flight. If a Chain does not reply within 30 seconds, the sender frees the slot and leaves the unacknowledged input due for retry. A failed delivery cools down independently and stays visible to the alarm. Cancelling a wait leaves durable work intact.

The source checks the binding and captures the selection tip once per call. It returns that bound when the subscription has a non-null acknowledgement at or beyond it. At zero the subscriber still needs an initial admission. A first admission at 43 covers a wait through 42, and a new change at 43 cannot extend a wait already captured at 42.

The consuming VersionRepo applies the whole input through one generated System command. An initial input replaces the rows for that binding, including inherited rows absent from the snapshot. A failure rolls back all its model writes. The release records its own `outcome`. On replay the command reads the retained input, so an intervening application command sees the selection at its original position. A successor that inherits an unchanged subscription replays those commands without receiving a second stream of deliveries.

The generated contract takes the version of the consuming release that first declares the binding. Changing the source or restoring a removed namespace starts a new subscription at the new release version. The consuming VersionRepo refuses earlier inputs for that namespace during replay, even if the old and new sources expose identical models.

### When the application can use a selection

Hosted startup opens the required owners before coordinating remote work. For each declared subscription, SystemRepo enrolls the subscriber, waits for admission through the captured tip and asks the consuming Chain for its retained assignments. Each assignment identifies a command and its destination index. SystemRepo checks the evaluation on the addressed release, including the bound Aggregate ID, the recorded input and its predecessor. The initial input and every required change must have a successful outcome. A later success cannot hide an earlier failure, even if the source has already cleaned up the pending rows.

When release Workers run behind a hosted router, the router must forward `subscribeAggregateSelection` and `catchupAggregateSelection` to the source Aggregate release. It forwards `subscribeServiceSelection` and `catchupServiceSelection` to the source Service release. Each call carries the source address and the complete subscription. The catch-up calls also carry the caller’s lifetime stream so a disconnection releases only that wait.

For a subscription lookup, the hosted registration issuer must pass both the source Worker’s version ID and the requested subscriber from `getAcceptedSystemSpec(versionId, subscriber)` to `InstanceWorker.getHostedSystemSpec(scope, versionId, subscriber)`. SystemRepo can then check both pins and the declaration in the subscriber’s retained catalog, even when the serving catalog omits that subscriber.

A newly pinned consumer stays closed to application queries, direct commands and retained capabilities during this work. Delivery, execution and replay can still use the accepted catalog. Session clients can retry a temporary access refusal. SystemRepo rechecks the deployment attempt before granting access. Previously ready pins keep their grants through a failed deployment and normal eviction.

A new Organization can arrive after the deployment finishes. AggregateChain registers the instance with SystemRepo. In the registration transaction, SystemRepo records pending enrollments for both directions. Its alarm calls the source VersionRepos after AggregateChain can accept callbacks. Each source takes over recovery once enrollment commits.

The first application request for an Organization’s profiles waits for that instance. A branch or rebuild that inherits the subscription uses its original assignments and must successfully replay them on its own release. Other ready Organizations remain available while it catches up.

## How a Repo opens its database

A **Repo** here is a Durable Object responsible for a particular database.
`getRepo` resolves a named stub. The receiving object owns activation.
For example, two releases of the same Aggregate instance address different
VersionRepos even though they share an AggregateChain.

1. `makeDORepo` parses the physical name and binds the database definition
   for that key. A child Repo can answer `preflightStorage` without
   activating. Its first ordinary request or alarm runs the activation
   gate. SystemRepo can defer activation for a read-only bootstrap check.
2. Before registration can change the catalog, `preflightRepoStorage` checks
   the migration ledger and expected source tables. Child registration
   checks the applicable deployment or Agent installation. A mismatch stops
   startup before applying schema changes.
3. `initializeMigratableSchema` rechecks the source. Empty storage gets the
   current graph and its represented migration history together. Existing
   storage must have an exact prefix of migration IDs and definition
   checksums. Existing storage may be at most one supported step behind
   because only the installed source can be inspected before any write.
   The Repo validates its physical tables against that source and commits
   the SQL step with its stamp.
4. `storage.sync()` confirms each step before proceeding. A later constructor
   failure can then resume at the confirmed prefix. The Repo confirms any
   first bootstrap before `onRepoStartup` resumes owner work. Unsupported
   storage stops activation and requires a separate migration or cutover
   decision. Never infer a reset from a failed startup.

`AggregateVersionRepo.readEvaluatedCommand` and
`ServiceVersionRepo.readEvaluatedCommand` can read a committed command after
eviction. They check the physical owner, schema and registration before
reading the publication outbox or VersionChain history. A cold read skips
schema initialization and replay. The VersionRepo checks its pending outbox
before reading published history, so an Archive outage can leave an original
readable from the pending copy. The next ordinary request or alarm runs
the full activation gate.

## Why work resumes after eviction

A Repo has one physical alarm. `makeRecoveryRegistry` attaches delivery
drains. `makeWakeRegistry` contributes Agent deadlines and installation work.
The SQL rows and cursors tell a new activation what remains to do.

A producer calls `repoAlarms.commitWithRecovery`. Under the scheduling permit
it arms the alarm **before** the transaction. Failure to arm prevents the
commit. A rollback may leave an empty pass, which is safe. Reversing the order
could strand a committed delivery if the object stopped between the writes.

The alarm protects a later pass, checks attached sources and schedules the
next deadline under the same permit. Only then does it launch independent
drains and enqueue due commands. A busy delivery keeps its place. Retryable failures
leave unacknowledged work pending. Recovery resumes from the last committed
step after a delay. A continuation content conflict pauses that delivery
for inspection. The alarm can retire when no work remains. A producer racing that decision must acquire
the same permit, so the idle pass cannot erase the producer's new alarm.

## Retire an executable safely

A release can still be needed by a pinned read, an unfinished command,
an external invocation or another executable declaration. `SystemRepo.retireRelease`
checks the accepted release and reconciles registered uses with their owners.
An unreachable owner or a different physical object cannot prove the old
registration is idle. Both block retirement. Admission stays open during
these inspections. A final synchronous transaction rechecks registrations and executable dependencies. A newly observed use
requires another inspection. Blockers leave the release available. Otherwise
the retirement marker prevents new grants, and retrying returns the retired
result. Retained declarations still support historical comparisons.

For rollout steps see [versioning and deployment](/handbook/versioning-and-deployment).
For a command that committed before interruption, follow
[publication and replay](/handbook/version-history) or
[external invocation recovery](/handbook/external-work#foreground-execution-and-alarm-recovery).
