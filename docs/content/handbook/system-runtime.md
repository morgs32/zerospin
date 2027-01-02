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
   dependencies, Actors, model ownership and scheduled grants. After validation it
   finalizes the contract lineages the releases can reach.
2. `makeSystemSpec` projects those declarations into a portable snapshot.
   Each owner has its own version registries. A release selects exact versions
   from that owner. An executable release lists only owned models in `models`.
   The portable release lists versions for all local models, including
   subscriptions. Each standalone `ReleaseSpec` includes those definitions
   so an owner release Worker can read them without loading the publisher.
   The [snapshot hash](/handbook/releases-and-systems#accept-the-complete-systemspec)
   covers portable facts. Executable callbacks, credentials and Effect Layers
   stay out of the snapshot.
3. The CLI resolves named release imports. The framework SystemWorker
   routes calls and owns the catalog and Chains. An owner release Worker
   supplies its executable declarations and materialization. A **pin** binds a release to the deployed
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
version and calls `initialize`. It rechecks the serving deployment before reporting success. First deployment
also verifies public ingress. After interruption, retain the deployment
records and [resume from the same project](/guides/develop-and-deploy#deploy-the-backend-then-connect-the-frontend).
A traffic change can already have happened when readiness fails.

**Hosted.** `deployCloud` sends the snapshot and compiled modules with one
attempt ID. A transport retry uses the same bytes and ID. The CLI checks the
digest, waits for readiness and confirms that the resulting deployment ID
matches the one serving at the Instance. A repeated attempt can recover its
recorded outcome even if another deployment has since taken over.

In SystemRepo, `hostedDeployment` checks retained owner builds and dispatch selections before committing the catalog and exact pins. For each affected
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
dependencies and scheduled grants. Reusing a version with different facts
is a conflict even if an intervening deployment omitted it.

`registerSystemSpecTx` saves the new snapshot when needed, updates the current
hash and marks owner initialization
pending. Losing the reply after commit leaves enough information to resume.
Repeating the current hash can retry failed initialization without creating
another snapshot. `initializeOwners` rechecks the selection after remote calls
and clears only the pending request it covered. Initialization rearms the designated release’s pending schedules.

## Deliver an Actor selection

[Users subscribes to invitations from every Team](/handbook/aggregates-and-services#subscribe-to-an-aggregate-selection). In the [other direction](/handbook/aggregates-and-services#subscribe-to-a-service-selection), each Organization subscribes to the profiles Users selects for its ID.

```text
Team AggregateVersionRepo → Users ServiceChain.admitAggregateSelection → each Users ServiceVersionRepo
Users ServiceVersionRepo → Organization AggregateChain.admitServiceSelection → each Organization AggregateVersionRepo
```

SystemRepo resolves the exact publisher and consumer releases. The publishing VersionRepo and destination Chain verify the source and destination addresses, publisher opt-in, consumer declaration, Actor version and exposed model projection. The delivery stream belongs to the verified publisher release and Actor, the stable destination Chain and, for an Aggregate publisher, the source instance.

Each entry in `release.subscriptions` owns three private version-1 contracts for its exposed models. They live outside authored `release.contracts` and have no public, trusted, Actor, extension or Session invocation path. The publisher can expose only its owned models. Each payload identifies the subscription by Actor name and, for an Aggregate publisher, carries the verified `sourceAggregateId`.

- `startSubscription` replaces the selected rows for this source with the snapshot in `rows`.
- `applySubscriptionDelta` links to `previousSourceIndex` and applies `upserted` and `deleted` together.
- `endSubscription` clears only this source’s scope.

Both directions preserve original IDs, model versions and publisher timestamps. Users keeps invitations from distinct Teams in separate scopes even when their original IDs match. A timestamp change alone updates that row. Replay and Actor projections use the same times.

SystemRepo opens the required owners and wakes each existing Organization once during startup. New instances initialize on first use. When AggregateChain registers a new instance, `SystemRepo.registerAggregate` records pending enrollments for both directions in the registration transaction. Its alarm calls the source VersionRepos once AggregateChain can accept callbacks. Each source arms its own alarm before committing enrollment. Repeating enrollment preserves the original position and any acknowledgement.

### From Team to Users

1. **Capture the baseline.** `AggregateVersionRepo.subscribeSelection` saves all resources selected by `invitationPublisher@1` and the materialization position (`enrolledAt`) in one transaction per new subscription. Even a dormant Team supplies its existing rows, including inherited branch resources. The first send contains only this baseline. Retries use the same rows and position, even if Team has since committed more invitations.
2. **Record each change.** During execution or first evaluation on replay, `captureSelectionChanges` compares each enrolled selection before and after all writes, including extensions. A related model can change which rows match. The transaction commits the model writes, materialization progress, new selection tip and one immutable delta per changed selection. Each delta contains every selected upsert and removal across models. Deleting a row and filtering it out have the same effect. Restoring an already evaluated command produces no new delta.
3. **Send linked changes.** After acknowledging the baseline, AggregateVersionRepo sends available deltas to `ServiceChain.admitAggregateSelection` in batches of up to 16 per binding. The publisher sets `previousSourceIndex` to the later of the preceding selected position and this destination’s enrollment position. If the last invitation change was at 40 and an unrelated write at 41 preceded a new enrollment, the delta at 42 links the existing destination to 40 and the new destination to 41. An add and its removal in separate commits remain two entries even when sent together.
4. **Admit in order.** ServiceChain checks the binding and exposed fields before admitting each subscription update. It refuses a missing predecessor or conflicting retry without appending that update. One transaction records the private command and its assignment, which includes the command ID and `serviceIndex`.
5. **Acknowledge the admitted prefix.** If ServiceChain commits 40 and refuses 42, it can return the assignment for 40. AggregateVersionRepo advances through 40 and retries from 42. A lost reply leaves the unacknowledged input available. ServiceChain verifies the retained input on retry, and an exact retry recovers the original assignment.

AggregateVersionRepo deletes a saved baseline after ServiceChain confirms durable admission, including an empty selection at position zero. ServiceVersionRepo applies the admitted command atomically. SystemRepo checks application on the exact required release before granting readiness.

The default backlog limit is **64 distinct pending source commits per AggregateVersionRepo**. A commit counts once across all selections and subscribers. At capacity, a command that would add a delta rolls back its entire materialization transaction with the retryable error `selection-backlog-full`. AggregateChain can retry that admitted command at the same position once delivery frees space. A command that leaves every selection unchanged needs no backlog space.

Startup replay can reach this limit before the Repo alarm can run. AggregateVersionRepo releases the execution permit, asks the same selection queue to deliver pending changes and retries the same prepared command once. If the backlog is still full, startup reports backpressure and keeps the pending changes for recovery.

### From Users to an Organization

`ServiceVersionRepo.subscribeSelection` freezes the selected rows and materialization position in the enrollment transaction. It sends the baseline by itself and then offers up to 16 linked deltas to `AggregateChain.admitServiceSelection`. It advances through the prefix that the Chain durably admits. The Service publisher queue has no source-commit cap. Both destination Chains enforce their own admission limits. Each AggregateVersionRepo evaluates the update at its assigned Chain position. The initial input replaces that Organization’s subscription rows in one transaction, removing profiles absent from the frozen snapshot.

If the reply for 42 is lost, Users retries the same snapshot at 42. AggregateChain recovers that assignment only for the exact input. Users then sends any subsequent linked deltas.

### Recovery and replay

Each source VersionRepo runs one `makeSelectionFanoutQueue` for all its subscribers. It closes the read transaction before calling the Chain. Each subscription has at most one delivery in flight. A missing reply frees the slot after 30 seconds. The original request can still reach the Chain after the timeout and a successful retry. A failed delivery cools down independently and stays visible to the Repo alarm. Other subscribers and other Teams can still make progress.

The publishing VersionRepo commits the latest admitted assignment and deletes changes that no destination still needs in one transaction. A destination waiting for its baseline still needs every change after `enrolledAt`. A stopping destination needs only changes through its frozen selected position. A released destination no longer holds payloads for other subscribers.

The Chain records `origin: 'subscription'`, `publisherName`, `publisherVersion`, `sourceIndex` and the private command with its payload. It assigns the ID, destination position and `admittedAt` once. The Chain acknowledges durable admission, then finalizes positions in order as earlier positions permit. Admission and finalization require no consumer evaluation. The admitted update has no original consumer release or Chain-level application outcome.

Each VersionRepo evaluates the retained input in order so an intervening application command sees the selection at its original position. A release with a matching subscription applies the changes atomically. If the subscription is absent or pinned to another publisher release, that position advances with no operations. Each successful evaluation records `success: null` and the admission time as `finalizedAt`. An error applying a required update rolls back the transaction and stalls only that release at the position. [Version history](/handbook/version-history#replay-a-finalized-command) explains how restart, branch and rebuild use the retained input and evaluations.

### Retire the last consumer

SystemRepo fences the retiring release against new application reads, writes and enrollments. In the same transaction it records which streams another executable release still needs and which must stop. Already admitted work and internal delivery can continue. SystemRepo then calls the publishing VersionRepo, which durably records the retiring evaluator’s binding even when it keeps the shared stream and its delivery progress. Where there is no enrolled interval, there is no end to deliver.

The publisher freezes the current materialization position and the latest selected position owed to the destination in one transaction. The owed position includes the subscription’s own baseline even when it is ahead of the shared selection tip. The publisher drains only that prefix, then sends `endSubscription` at the frozen materialization position. It uses the acknowledged start command ID to identify the interval. Retirement waits for the publisher to record the Chain’s assignment for the end. After acknowledgement, that interval has no more delivery work. Eviction during the drain preserves the frozen stop and exact unacknowledged inputs.

A successor arriving after stop capture waits for that acknowledgement, then freezes a new snapshot. Its private start delivery carries `previousEndCommandId`, which is null for the first enrollment. The end delivery carries `startCommandId`. The Chain checks for an exact historical retry before testing the current interval’s predecessor. It retains the end assignment as evidence for the next start and returns the original assignment for an exact old retry. A delayed start cannot reopen an ended interval. A delayed end for start 40, already ended at 60, cannot close start 80 even when all three have the same source position. The predecessor IDs stay in the delivery and assignment records. Admitted subscription updates keep their regular payloads.

### Change a release pin

Adding Team release 3 leaves Users pinned to Team release 2. A new Users release uses [`rebuildFrom`](/handbook/version-history#evaluate-inputs-with-rebuildfrom) to pin Team 3. The rebuild skips every Team 2 update from the first position in its history, including updates before its first Team 3 snapshot.

Each Team 3 instance captures a snapshot for the new pin. The snapshot replaces only that instance’s scope in one transaction. A failed replacement rolls back the scope and its evaluation together. Other instances keep their own rows, and the predecessor keeps its independently evaluated history. Delivery continues from each snapshot’s captured position.

### When the application can use a selection

The Repo alarm and `catchupSelection` share the same sender. For initialization, SystemRepo names the attempt when it requests enrollment. The publishing VersionRepo records the materialization position and the last required selected position in the same storage transaction as enrollment. The publisher stores both positions and the interval under the exact publisher stream and initialization ID. A different eligible evaluator reuses that record for the same attempt. If the reply is lost or the publisher is evicted, the same request recovers that record without taking a new snapshot or reading a newer tip. The publisher keeps the bound across retries so a delayed request cannot recapture it or use another interval’s progress.

The last required selected position can be earlier than the materialization position. If writes through 9 last changed a selection at 5, an existing subscriber needs the command at 5, while a subscriber enrolled at 9 needs its frozen start at 9. No command is needed for unchanged source positions. Catch-up waits for durable admission through the recorded selected position; even zero requires a non-null acknowledgement. Changes after the bound continue through ordinary delivery.

During startup of a registered System, either through hosted deployment or a local development or self-hosted Worker, SystemRepo waits for catch-up, then asks the consuming Chain for the retained assignments through the captured selected position. It checks each evaluation on the addressed release, including the Aggregate ID, recorded input and predecessor. The initial input and every required delta must have a successful `outcome`. A later success cannot hide an earlier failure, even after source cleanup. For a branch, the required release reads evaluations through its inclusive checkpoint from the predecessor’s history and evaluates later assignments itself. A rebuild evaluates its own assignments from the retained input. On retry, SystemRepo reuses completed owner startup checkpoints. It reads retained evaluations without starting replay, and if an evaluation is missing it finalizes and replays only through that assignment’s destination position. A cold VersionRepo checks registration, storage and predecessor initialization before bounded replay, but does not wait for the newer finalized tip to prove the recorded obligation. Normal startup can still catch up to its own finalized prefix.

The recovery alarm, public `initialize` and hosted catalog commit join owner startup for the exact pending attempt. A replacement can start independently, even at the same SystemSpec hash. A retry of the same attempt reuses its fixed publisher bounds. A fresh attempt at the same hash captures its own bounds.

After owner startup, SystemRepo pages registered physical ActorVersionRepo keys for each owner and its designated scheduling release. The addressed AggregateVersionRepo or ServiceVersionRepo reconciles its own alarms, including when the owner has no registered Actors, and asks the applicable ActorVersionRepos to reconcile theirs. SystemRepo records each page before delivery and advances the attempt only after its acknowledgement. The recovery alarm resumes the same page after interruption, and a reply from a superseded attempt cannot advance the replacement.

An ActorVersionRepo registers its physical key before applying evaluations. Committing a schedule arms its own recovery, so an Actor registered behind the cursor can start its deadline without being visited by the activation pass. Schedule activation waits for local alarm reconciliation. Chain admission checks the current dispatcher and the addressed release's grant when it receives a due occurrence.

Read-only deployment preflight rejects records that cannot identify that attempt, including any pending record in a provisioned catalog with no accepted snapshots. Replacing the pending attempt clears its SystemRepo startup checkpoints in the catalog transaction. The publisher keeps its bounds, and an obsolete owner reply cannot recreate a cleared checkpoint.

When release Workers run behind a hosted router, route `subscribeAggregateSelection`, `catchupAggregateSelection` and `stopAggregateSelection` by the source Aggregate address. Route `subscribeServiceSelection`, `catchupServiceSelection` and `stopServiceSelection` by the source Service address. Subscribe takes the source address and the complete subscription. Catch-up takes those arguments and the caller’s lifetime stream so a disconnection releases only that wait. Stop takes the source address and `{ binding, keepStream }`, where `binding` names the exact retiring evaluator. Its reply reports whether the stop obligation is complete.

For a subscription lookup, the hosted registration issuer must pass both the source Worker’s version ID and the requested subscriber from `getAcceptedSystemSpec(versionId, subscriber)` to `InstanceWorker.getHostedSystemSpec(scope, versionId, subscriber)`. SystemRepo can then check both pins and the declaration in the subscriber’s retained catalog, even when the serving catalog omits a ready subscriber. For pending enrollment SystemRepo checks the exact evaluator and binding in the current catalog. If A is selected again after B, pending enrollment uses A, regardless of when its snapshot was first stored.

Registering a newly pinned consumer closes application queries, direct commands and retained capabilities while readiness is pending, including in a registered non-hosted System. Delivery, execution and replay can still use the accepted catalog. Session clients can retry a temporary access refusal. SystemRepo rechecks the exact pending attempt before granting access. For a non-hosted System, the joined owner startup commits the grants after readiness. Hosted application access opens when the matching deployment activates. Previously ready pins keep their grants through a failed deployment and normal eviction.

Once SystemRepo grants application access, ordinary queries and named reads can use the addressed VersionRepo’s committed materialization after eviction. Startup preparation still checks registration, storage and predecessor initialization. The read acquires its release-use pin before accessing rows, but does not wait for replay through a later finalized position. Explicit finalized reads and Session access checks still catch up to the finalized prefix they require.

VersionRepos prepare startup and obtain a release-use pin before replaying for Session authorization or access. If the required prefix cannot be applied, the Session reports temporary unavailability and withholds snapshots, WebSocket tickets, and protected browser-command pages. The VersionRepo releases the pin after its covered checks finish. Freshness replay stops at the captured finalized position. The Chain still applies preceding commands before executing an already admitted original.

The first application request for a new Organization’s profiles waits for that instance. Before granting access, SystemRepo checks that the catalog selection is still the one that captured the readiness bound. If local registration selects A, then B, then A again, a reply from the first selection of A cannot grant access and the next request captures a fresh bound. A retry or a registration that leaves the current selection in place keeps its bound. Hosted first use also checks the deployment’s serving identity and order. Other ready Organizations remain available while the new instance catches up.

## How a Repo opens its database

A **Repo** here is a Durable Object responsible for a particular database.
`getRepo` resolves a named stub. The receiving object owns activation.
For example, two releases of the same Aggregate instance address different
VersionRepos even though they share an AggregateChain.

1. `makeDORepo` parses the physical name and binds the database definition
   for that key. A child Repo can answer `preflightStorage` without
   activating. The first operation that needs local state runs startup
   preparation. SystemRepo can defer activation for a read-only bootstrap
   check.
2. Before registration can change the catalog, `preflightRepoStorage` checks
   the migration ledger and expected source tables. Child registration
   checks the applicable deployment. A mismatch stops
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
readable from the pending copy. An alarm runs startup preparation before
its registered recovery work. It does not wait for the VersionRepo’s full
startup replay.

## Why work resumes after eviction

A Repo has one physical alarm. `makeRecoveryRegistry` attaches delivery
drains. `makeWakeRegistry` contributes pending command deadlines.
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
registration is idle. A synchronous transaction rechecks registrations and
executable dependencies before committing retirement. Retained declarations
still support historical comparisons.

For a subscription consumer, SystemRepo first checks whether any executable
declaration still requires that release. If none does, SystemRepo records a
durable fence against new application reads, writes and enrollments. Previously
admitted work and private subscription delivery can finish. Each application
call obtains fresh authority from SystemRepo, even when another call with the
same capability is active.

SystemRepo records an enrollment's stable stream before calling the publisher,
including during first use of an Aggregate that has yet to register. The
retirement fence records which of those streams another executable consumer
still shares. SystemRepo dispatches the resulting
[publisher stop obligations](#retire-the-last-consumer) and waits for their
confirmation before authorizing a successor enrollment. SystemRepo can finish
retirement once the stop obligations and earlier uses are cleared. Alarms can
retry the exact obligations after eviction.

An executable consumer protects the exact publisher release named in its
retained subscription declaration before any consumer instance enrolls. An
active subscription also protects that publisher until its end is durably
admitted. A blocked retirement leaves the publisher open. Authored command and
read dependencies still apply.
Deployment preflight checks the exact release graph across retained executable
releases and pending declarations. It rejects cycles containing a subscription
edge, including cycles that return through authored dependencies. A fresh hosted
begin leaves storage untouched if dependency preflight finds a cycle or a
dependency on a retired release. An already pending attempt settles through the
ordered deployment receipt path when a retry finds either conflict. Catalog
registration rechecks the decision before accepting the candidate.

For a fixed subscription storage change, follow the [read-only rollout preflight](/guides/develop-and-deploy#inspect-storage-before-a-framework-rollout). It checks both retained declarations and physical layouts, including registrations for owners that can still open their first Chain. An incompatible result leaves the serving Worker and its storage available.
For a command that committed before interruption, follow
[publication and replay](/handbook/version-history) or
[external invocation recovery](/handbook/external-work#foreground-execution-and-alarm-recovery).
