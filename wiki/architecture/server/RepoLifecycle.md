---
title: Repo construction, activation and storage lifecycle
updated: 2026-12-18
sources:
  - path: packages/system-worker/src/SystemRepo/registerSystemSpec/recordAgentInstallations.ts
    sha: 14769ab1bea879efdf766b83b8a157d726272475
    lines: 61-101
  - path: packages/system-worker/src/SystemRepo/hostedCatalog.ts
    sha: 6df2d5855f5e6b907aadb8f29d25395a4374b126
    lines: 231-278
  - path: packages/system-worker/src/ServiceChain/enrollServiceReleases/enrollServiceReleases.ts
    sha: 321648ffc3f922fb66fd9399d2e234cc94ddb2eb
    lines: 1-132
  - path: packages/system-worker/src/runWorkerInvocation/runWorkerInvocation.ts
    sha: 19a63143ab16acb4e6d18fd56b126fd6c17ad793
    lines: 22-70
  - path: packages/system-worker/src/reportWorkerFailure/reportWorkerFailure.ts
    sha: 22fb59ae5101f2f61f89c5796515d4b08758ff72
    lines: 1-16
  - path: packages/shapes/src/runSynchronousExit.ts
    sha: 8ab8a309fd7e8999259ec739d335e0fdc48e185f
    lines: 18-75
  - path: packages/system-worker/src/makeDORepo/makeDORepo.ts
    sha: e5f49275612b4ccc3da33149cfe39dd0ccf53c24
    lines: 102-350
  - path: packages/system-worker/src/SystemRepo/registerRepo/registerRepo.ts
    sha: 6c740fc8d74d059c17e6d4e3bba0d87082926d4c
    lines: 33-51
  - path: packages/system-worker/src/makeMigratableDORepo/initializeMigratableSchema.ts
    sha: 076d487b177bc5ed8e3aec57dccc1a8160925b45
    lines: 34-108
  - path: packages/system-worker/src/AggregateActorVersionRepo/AggregateActorVersionRepo.ts
    sha: 22359e4f81d4fbf6485c0f0587f9854f8d657c6c
    lines: 65-74
  - path: packages/system-worker/src/makeMigratableDORepo/makeMigratableDORepoConfig.ts
    sha: e2837cc0d6db49da3766e74f0ae75a924fd90d11
    lines: 23-90
  - path: packages/system-worker/src/SystemRepo/registerSystemSpec/registerSystemSpec.ts
    sha: 96e463a89175e7d5495952ec2bc3391d3ead5d4a
    lines: 32-92
  - path: packages/system-worker/src/SystemRepo/registerSystemSpec/registerSystemSpecTx.ts
    sha: f974af7cf62daa02485deac933d46354b307de2a
    lines: 82-155
  - path: packages/system-worker/src/SystemRepo/registerAggregate/registerAggregate.ts
    sha: 691c7bc4654a15d4c720c40b0d5e02f75bafd297
    lines: 13-19
  - path: packages/system-worker/src/SystemRepo/initialize/initialize.ts
    sha: d3dbefac9c8e1a5f983ee6e649846a1eb6e950c5
    lines: 37-197
  - path: packages/system-worker/src/SystemRepo/hostedDeployment/hostedDeployment.ts
    sha: 8033e39960acd0add2f00984dde0485319239318
    lines: 784-863
  - path: packages/system-worker/src/AggregateChain/enrollAggregateReleases/enrollAggregateReleases.ts
    sha: 4ae24cda98069ff0aef40c9ef166af1a1fb5e947
    lines: 1-62
  - path: packages/system-worker/src/makeMigratableDORepo/migrationHistory.ts
    sha: dbb33b273a1dbd27d3f918c3b1cb7c5d5c7cdc2e
    lines: 15-81
  - path: packages/system-worker/src/makeMigratableDORepo/provisionMigratableSchemaTx.ts
    sha: 71a1aed6381c50907c52b0122abd267e5d8600b7
    lines: 19-25
  - path: packages/system-worker/src/makeMigratableDORepo/applyMigratableDORepoMigrationTx.ts
    sha: da78277b0f2c4d2582ad0ac22d8e51a359011e84
    lines: 24-42
  - path: packages/system-worker/src/makeDORepo/awaitStartup/awaitStartup.ts
    sha: e58a60d560b9fd2eb1b959dac2bbf0807e933bca
    lines: 3-5
  - path: packages/owner-release-worker/src/AggregateVersionRepo/catchupMaterialization/catchupMaterialization.ts
    sha: 08815a0e33e8b7f8c77c5589433cd5286daa064d
    lines: 14-17
  - path: packages/owner-release-worker/src/ServiceVersionRepo/catchupMaterialization/catchupMaterialization.ts
    sha: 60312bc610486165df9bd57889c778b140af442d
    lines: 13-16
  - path: packages/system-worker/src/SystemRepo/retireRelease/retireRelease.ts
    sha: d64ed483e10455e173fbd1fd14431ddc1cad1112
    lines: 51-89
  - path: packages/system-worker/src/SystemRepo/releaseUse/reconcileReleaseUse.ts
    sha: 31ef92d6c972b2bc17cec12c042017ee24e67dec
    lines: 73-106
  - path: packages/system-worker/src/SystemRepo/releaseUse/makeChainReleaseWork.ts
    sha: e3da55758e19152c4892b4ba392dd372ea94ec77
    lines: 112-123
  - path: packages/system-worker/src/SystemRepo/SystemRepo.ts
    sha: a89d677471648eaf3fb15fb1846dbc2b54b02755
    lines: 659-668
  - path: packages/system-worker/src/ServiceChain/admitExternalContinuation.ts
    sha: b9b5fa778d4761f15275f8c62d807cbd9174c989
    lines: 107-115
  - path: packages/system-worker/src/AggregateChain/admitExternalContinuation.ts
    sha: f9c1b50db2eb5fc8da9625b38e983f6f9d508c7c
    lines: 109-116
  - path: packages/system-worker/src/SystemRepo/preflightAcceptedSystemSpec.ts
    sha: 5662fd8a3d2c12a18aa4046234832ddcf5e90426
    lines: 84-117
  - path: packages/core/src/system/getReleaseDependencies.ts
    sha: 6db2827a207b402431ac5ede6aa0b18cf3910d91
    lines: 60-75
---

# Repo construction, activation and storage lifecycle

`makeMigratableDORepo` uses `makeDORepo`, which binds an explicit Durable Object base class, physical name/key, namespace, database declaration, shared managed runtime and required invocation/RPC-encoding policies. It owns registration, schema initialization, optional bootstrap and activation order. Concrete Repos own subscriptions and alarm registries; construction alone grants no authorization or resource readiness.

`AggregateAgentNodeRepo` and `ServiceAgentNodeRepo` open their operational tables using `makeMigratableDORepo`. Activation validates the stored model table definitions alongside those tables. The Agent installation transaction replaces its model tables and pending work. [Schema activation](../../../packages/system-worker/src/makeMigratableDORepo/initializeMigratableSchema.ts) · [Table replacement](../../../packages/system-worker/src/agentNodeRepo/agentMaterializedTables.ts)

## Trigger

1. A Repo lookup computes the physical name and returns a namespace stub. Addressing that stub causes receiver construction; lookup itself does not initialize storage or authenticate the caller.
   - [`makeDORepo.ts:217-230`](../../../packages/system-worker/src/makeDORepo/makeDORepo.ts#L217-L230) — static `getRepo` derives the exact name and calls the selected namespace's `getByName` lazily.

```mermaid
sequenceDiagram
  participant makeDORepo
  participant runSynchronousExit
  participant reportWorkerFailure
  participant SystemRepo
  participant initializeMigratableSchema
  participant DurableObjectStorage
  participant AggregateActorVersionRepo
  makeDORepo->>runSynchronousExit: initialize(...), shared runtime.runSyncExit
  runSynchronousExit-->>makeDORepo: final synchronous Exit
  alt initialization failed
    makeDORepo->>reportWorkerFailure: labelled Cause before preserved constructor failure
  else initialized
  makeDORepo->>SystemRepo: registerRepoWithSystem(...)
  SystemRepo-->>makeDORepo: physical registration committed
  makeDORepo->>initializeMigratableSchema: initializeMigratableSchema(...)
  opt fresh graph or committed pending schema step
    initializeMigratableSchema->>DurableObjectStorage: storage.sync()
  end
  initializeMigratableSchema-->>makeDORepo: current schema validated
  opt bootstrap callback configured and marker absent
    makeDORepo->>makeDORepo: bootstrap(...)
    makeDORepo->>DurableObjectStorage: storage.sync()
  end
  makeDORepo->>AggregateActorVersionRepo: onRepoStartup()
  AggregateActorVersionRepo-->>makeDORepo: required subscription complete
  Note over makeDORepo: Failed startup rejects the gate with a formatted native Error
  end
```

## Annotated workflow steps

1. Resolve physical identity and the owner database through the existing synchronous completion policy.
   - [`makeDORepo.ts:246-249`](../../../packages/system-worker/src/makeDORepo/makeDORepo.ts#L246-L249) — invokes `runSynchronousExit` using the supplied managed runtime's `runSyncExit`.
2. Obtain the final synchronous Exit, including independent cleanup failures after a suspension.
   - [`runSynchronousExit.ts:18-75`](../../../packages/shapes/src/runSynchronousExit.ts#L18-L75) — flushes synchronous continuations, interrupts suspensions and combines retained cleanup reasons.
3. For failed initialization, report the final Cause before preserving the constructor failure; reporting never opens the startup gate or replaces the error.
   - [`makeDORepo.ts:250-256`](../../../packages/system-worker/src/makeDORepo/makeDORepo.ts#L250-L256) — reports the failed Exit with its namespace label, then uses `Effect.runSync(exit)` for the original throw/value behavior.
   - [`reportWorkerFailure.ts:4-16`](../../../packages/system-worker/src/reportWorkerFailure/reportWorkerFailure.ts#L4-L16) — skips pure interruption, formats one labelled string and contains diagnostic failures.

4. After synchronous identity/database binding and derived field initialization, require the child's complete compiled SystemSpec hash before touching child SQL.
   - [`makeDORepo.ts:264-280`](../../../packages/system-worker/src/makeDORepo/makeDORepo.ts#L264-L280) — defers gated startup until derived fields exist, then registers the child first.
5. Commit physical Repo metadata only when that whole SystemSpec was accepted earlier.
   - [`registerRepo.ts:33-51`](../../../packages/system-worker/src/SystemRepo/registerRepo/registerRepo.ts#L33-L51) — reads permanent accepted-hash membership before the physical metadata transaction.
6. Enable foreign keys, validate retained migration history and provision or validate the current schema.
   - [`makeDORepo.ts:283-287`](../../../packages/system-worker/src/makeDORepo/makeDORepo.ts#L283-L287) — reads bootstrap state and enters schema initialization before bootstrap or owner activation.
7. Confirm fresh provisioning and each committed schema step before fallible later construction work.
   - [`initializeMigratableSchema.ts:34-44`](../../../packages/system-worker/src/makeMigratableDORepo/initializeMigratableSchema.ts#L34-L44) — maps `storage.sync()` failure to a durability error.
   - [`initializeMigratableSchema.ts:89-108`](../../../packages/system-worker/src/makeMigratableDORepo/initializeMigratableSchema.ts#L89-L108) — confirms fresh graph provisioning or each pending migration before continuing.
8. Return only after the current physical graph/history has been validated.
   - [`initializeMigratableSchema.ts:102-108`](../../../packages/system-worker/src/makeMigratableDORepo/initializeMigratableSchema.ts#L102-L108) — validates the ledger prefix and current graph without silently repairing mismatches.
9. If configured and not already successful, run bootstrap and retain `_isBootstrapped` only after callback success.
   - [`makeDORepo.ts:289-291`](../../../packages/system-worker/src/makeDORepo/makeDORepo.ts#L289-L291) — invokes the nullable bootstrap and then writes its marker.
10. Confirm bootstrap writes before entering fallible owner activation.
    - [`makeDORepo.ts:292-304`](../../../packages/system-worker/src/makeDORepo/makeDORepo.ts#L292-L304) — awaits durability, then the concrete `onRepoStartup` Effect.

11. Await the concrete Repo's required local catch-up/subscription before opening the constructor concurrency gate.
    - [`AggregateActorVersionRepo.ts:65-74`](../../../packages/system-worker/src/AggregateActorVersionRepo/AggregateActorVersionRepo.ts#L65-L74) — awaits its source subscription, independently scheduling pending publication.

12. Complete startup through the same supplied runtime/invocation policy; reject the native activation gate with a formatted `Error` if startup fails.
    - [`makeDORepo.ts:306-323`](../../../packages/system-worker/src/makeDORepo/makeDORepo.ts#L306-L323) — captures the complete startup Exit and formats a failed Cause as a native `Error` before rejecting `blockConcurrencyWhile`. Internal typed failures and resolved RPC envelopes are unchanged.

Synchronous identity/database construction remains available before derived fields initialize. The same internal reporter handles escaping failures from asynchronous invocation and RPC execution; it does not require optional OTLP export or turn resolved business `Failure` results into crash logs. No request or payload snapshot is added. Each reporting seam may observe a propagated failure; no process-wide exactly-once logging guarantee is made.

- [`makeDORepo.ts:256-261`](../../../packages/system-worker/src/makeDORepo/makeDORepo.ts#L256-L261) — assigns the successful synchronous result before scheduling gated startup.
- [`runWorkerInvocation.ts:26-43`](../../../packages/system-worker/src/runWorkerInvocation/runWorkerInvocation.ts#L26-L43) — observes the provided invocation's escaping Cause inside its existing mask, retaining cleanup defects before pending interruption resumes.
- [`runWorkerInvocation.ts:54-69`](../../../packages/system-worker/src/runWorkerInvocation/runWorkerInvocation.ts#L54-L69) — reports failures escaping the internal RPC encoder inside its existing mask; resolved encoded refusals remain quiet.

## Identity, composition and accepted SystemSpecs

Production classes supply `repoType` and `system` together. The factory derives each child's actual complete compiled SystemSpec; SystemRepo exempts itself so initial acceptance can occur. Standalone compositions omit the pair, supply their own namespace declaration and still provide runtime/invocation/encoding policies. The generic factory imports no application config or replacement runtime. Database/name config stays independent of executable deployment configuration. Optional abbreviations default to null; a nonnull prefix changes physical identity and must be understood as addressing another Durable Object.

- [`makeDORepo.ts:108-133`](../../../packages/system-worker/src/makeDORepo/makeDORepo.ts#L108-L133) — types the paired System registration options and standalone omission.
- [`makeMigratableDORepoConfig.ts:60-90`](../../../packages/system-worker/src/makeMigratableDORepo/makeMigratableDORepoConfig.ts#L60-L90) — normalizes optional bootstrap/abbreviation and constructs exact physical-name parsing.

The **whole SystemSpec is accepted or rejected**. `registerSystemSpec` validates portable candidate content and recomputes its hash. Its candidate may come from a different executing Cloudflare Worker version. Under the SystemRepo input gate, it compares immutable version facts against all retained snapshots. A changed selection arms the recovery alarm before one synchronous transaction retains the snapshot and owner pins, selects the current hash, records affected Agent installations and retirements and records the selected hash for owner initialization. Read-only preflight rejects incompatible pending owner initialization records and a pending hash that differs from the current catalog. Finish that work on the serving deployment before switching. Deployment waits for [each affected Chain to acknowledge activation or removal](./AgentExecution.md#initialization-and-replacement). Submitting the same catalog again or reusing verified hosted pins preserves the selection. When SystemRepo requeues a failed installation on a later Aggregate, the same transaction records `retryFailed: true` on that pending Agent installation and schedules owner initialization. A superseding catalog preserves the retry while it still selects that installation. The alarm can resume it after eviction, even if the caller never reaches `initialize()`. Conflict retains no partial facts. Omitted versions remain protected by older permanent snapshots. Registration and ticket issuance check membership. Executable callbacks, codec transforms and SQL schemas are outside that metadata hash. See [SystemApi](../SystemApi.md#whole-systemspec-acceptance-and-hash-gates) and [AuthoredSystem](../AuthoredSystem.md#accepted-systemspec-hash-gates).

- [`registerSystemSpec.ts:32-92`](../../../packages/system-worker/src/SystemRepo/registerSystemSpec/registerSystemSpec.ts#L32-L92) — checks the candidate hash and handles failed installations even when the catalog is unchanged.
- [`registerSystemSpecTx.ts:82-155`](../../../packages/system-worker/src/SystemRepo/registerSystemSpec/registerSystemSpecTx.ts#L82-L155) — checks retained declarations and records pending Agent work in the catalog transaction.

### Hosted readiness

`SystemRepo.hostedDeployment` commits verified pins and pending initialization together under `commitWithRecovery`. [`commitHostedCatalog`](../../../packages/system-worker/src/SystemRepo/hostedCatalog.ts) records the attempt ID, acceptance order and affected Services, including omitted Services and work still owed by a superseded attempt. The pending record identifies newly listed versions that still need startup. The prior deployment ID remains serving during initialization.

1. `SystemRepo.initializeOwners` calls [`ServiceChain.enrollServiceReleases`](../../../packages/system-worker/src/ServiceChain/enrollServiceReleases/enrollServiceReleases.ts) with complete desired membership on both warm and cold Chains. The Chain stores its highest applied order and request in the same transaction as subscriber changes, branch floors and rebuild watermarks. It preserves existing progress and returns the applied order and attempt ID. An exact retry recovers that reply. An older request returns current progress without replacing membership. A conflicting equal order fails.
2. After every affected Chain acknowledges this attempt, `SystemRepo` waits for each newly listed `ServiceVersionRepo.awaitStartup()`. Startup imports any branch and materializes through the finalized prefix captured at startup. Subsequent replay proceeds asynchronously. An omitted release keeps its cursor, stops ordinary replay and completes any pending branch import so `acknowledgeServiceBranch` can release its compaction floor.
3. Each registered Aggregate instance refreshes replay membership and compaction floors on `AggregateChain.enrollAggregateReleases()`. The selected AggregateVersionRepos finish startup. The affected Chains acknowledge Agent activation or removal after snapshot installation.
4. `SystemRepo` checks the current attempt, order, selected hash and verified pins before publishing the serving decision. A lost reply or interrupted startup leaves the attempt recoverable. A delayed acknowledgement cannot clear a newer attempt’s initialization.

- [`initialize.ts:77-197`](../../../packages/system-worker/src/SystemRepo/initialize/initialize.ts#L77-L197) — enrolls Service releases, awaits VersionRepo startup, initializes registered Aggregates and then waits for Agent activation.
- [`hostedDeployment.ts:815-863`](../../../packages/system-worker/src/SystemRepo/hostedDeployment/hostedDeployment.ts#L815-L863) — checks the pending attempt, selection and verified pins again before recording a failed installation or publishing the serving decision.

Physical registration can survive later schema/bootstrap/activation failure and is not proof of readiness. AggregateChain separately registers its Aggregate name/ID during owner activation, before enrolling releases. A failed membership insert leaves physical metadata and initialized storage; the next activation retries it. Catalogue membership can also precede later activation failure. Discovery reads do not repair either catalogue or materialized resources. Agent initialization retains its own recovery ownership.

- [`registerAggregate.ts:13-19`](../../../packages/system-worker/src/SystemRepo/registerAggregate/registerAggregate.ts#L13-L19) — inserts idempotent Aggregate membership independently of physical Repo metadata.
- [`enrollAggregateReleases.ts:20-61`](../../../packages/system-worker/src/AggregateChain/enrollAggregateReleases/enrollAggregateReleases.ts#L20-L61) — reserves recovery and enrolls the Aggregate releases against the current catalog.

## Current schema mechanisms and hard cutovers

The factory still supports an immutable ordered SQL migration declaration and two-column `applied_migrations` ledger (`migrationId`, `definitionChecksum`). Baseline is zero; positive authored IDs are safe, strictly increasing and may have gaps. SHA-256 covers the exact `[id, name, sqlStatements]` tuple. Retained history must be an exact supported prefix. Fresh storage provisions the current graph and stamps represented history without replaying historical DDL. A pending step atomically executes SQL, stamps and validates the ledger; the final step also validates the complete physical graph before commitment. `storage.sync()` confirms each step, so earlier confirmed steps survive a later failure.

- [`migrationHistory.ts:15-49`](../../../packages/system-worker/src/makeMigratableDORepo/migrationHistory.ts#L15-L49) — validates IDs/names and hashes exact immutable migration tuples.
- [`migrationHistory.ts:60-81`](../../../packages/system-worker/src/makeMigratableDORepo/migrationHistory.ts#L60-L81) — requires stored history to be a complete prefix of supported declarations.
- [`provisionMigratableSchemaTx.ts:19-25`](../../../packages/system-worker/src/makeMigratableDORepo/provisionMigratableSchemaTx.ts#L19-L25) — provisions the current graph and stamps history without executing old SQL.
- [`applyMigratableDORepoMigrationTx.ts:24-42`](../../../packages/system-worker/src/makeMigratableDORepo/applyMigratableDORepoMigrationTx.ts#L24-L42) — applies/stamps/validates one step in one synchronous transaction.

These existing generic mechanisms do not override the repository's pre-release policy: changed fixed schemas require empty affected storage, explicitly authorized resets and no translation/adoption compatibility. This documentation migration adds no SQL migration and performs no reset. Unstamped retained application storage, including a view-only graph, fails with `migratable-do-repo-storage-reset-required`; it is not adopted. Physical validation compares columns/defaults/keys/foreign keys/indexes and supported partial predicates; mismatches fail without schema repair. Contract payload lineage adapters remain a different concern.

- [`initializeMigratableSchema.ts:65-101`](../../../packages/system-worker/src/makeMigratableDORepo/initializeMigratableSchema.ts#L65-L101) — rejects reserved schema names and unstamped retained objects before current-graph provisioning.

## Subscriptions, failure and reconstruction

Every incoming event, including `awaitStartup()` and alarm delivery, waits for constructor startup. Successful bootstrap skips only bootstrap on reconstruction; identity, accepted-hash registration, schema validation and owner activation run again. A bootstrap failure retries bootstrap; a later activation failure does not undo already confirmed bootstrap. Typed subscription or transport failure keeps readiness closed rather than reporting success and deferring the required subscription to an alarm. Catch-up resumes committed cursors after partial progress. Remote paging/enrollment must not hold execution permits or SQL transactions needed by local receipt; source enrollment cannot take the drain semaphore, as [DeliveryAndRecovery](./DeliveryAndRecovery.md#fanout-catch-up-and-enrollment) explains.

- [`makeDORepo.ts:264-323`](../../../packages/system-worker/src/makeDORepo/makeDORepo.ts#L264-L323) — preserves exact registration/schema/bootstrap/activation sequencing under the constructor gate.
- [`awaitStartup.ts:3-5`](../../../packages/system-worker/src/makeDORepo/awaitStartup/awaitStartup.ts#L3-L5) — readiness itself has no repair work after that gate.

VersionRepo activation catches up through one captured finalized prefix.
The admission Chain retains release enrollment. A lost original reply can
leave the local checkpoint ahead of that prefix. Catch-up preserves it.
A selected projection catches up and enrolls on activation.

Ordinary queries and snapshots read committed local materialization.
[Protected Aggregate access](./SelectedViews.md#protected-aggregate-access)
also catches up through a fixed finalized prefix before authorization,
each access check and each named Aggregate API read. These reads leave
pending originals to normal execution. Explicit command-result and
predecessor waits retain their own bounded workflow. Large startup
catch-ups can exceed Cloudflare's constructor concurrency limit.

- [`catchupMaterialization.ts:14-17`](../../../packages/owner-release-worker/src/AggregateVersionRepo/catchupMaterialization/catchupMaterialization.ts#L14-L17) — calls the existing source-bound catch-up without new enrollment.
- [`catchupMaterialization.ts:13-16`](../../../packages/owner-release-worker/src/ServiceVersionRepo/catchupMaterialization/catchupMaterialization.ts#L13-L16) — retains the separate Service finalized-prefix path.

## Explicit alarm ownership

`makeDORepo` owns the physical alarm. Recovery-owning Repos attach RecoveryRegistry before constructing queues. Agent Node Repos attach WakeRegistry before constructing their runtime. Before a producer commits, `repoAlarms.commitWithRecovery` arms an immediate alarm under the scheduling permit. `onAlarm` uses that same permit to protect a successor, inspect current durable obligations and retain the earliest Agent deadline. It starts eligible background drains independently via `ctx.waitUntil` outside the permit. A busy or cooling drain leaves recovery armed. Only an idle alarm can retire delivery recovery. PartyServer calls this same hook through its initialized alarm path. [Delivery and recovery](./DeliveryAndRecovery.md#independent-failures-and-durable-recovery) · [Agent execution](./AgentExecution.md#initialization-and-replacement)

- [Repo alarm scheduling](../../../packages/system-worker/src/makeDORepo/makeRepoAlarms.ts)

The [pre-consolidation lifecycle README](https://github.com/morgs32/zerospin/blob/79c1824b1a0353f770211851c0bfe1cc54d0ba46/packages/system-worker/src/makeMigratableDORepo/README.md) preserves historical mechanics and context. Its blanket instruction to append a migration for framework table changes is superseded by current pre-release hard-cutover policy; it is not carried forward as a project requirement.

## Explicit owner release retirement

An explicit retirement covers one Service release or every instance of one Aggregate release. A newer release can already serve unpinned calls while the older release still has executable callers or outstanding work. The Service path below shows the decision for one release. Each registered AggregateChain is inspected separately for an Aggregate release.

```mermaid
sequenceDiagram
  participant Caller
  participant SystemRepo
  participant ServiceChain
  participant ServiceVersionRepo
  participant decideRetirementTx
  Caller->>SystemRepo: systemRepo.retireRelease(...)
  SystemRepo->>ServiceChain: chain.inspectReleaseWork(...)
  SystemRepo->>ServiceVersionRepo: repo.inspectPinnedReads(...)
  SystemRepo->>decideRetirementTx: decideRetirementTx(...)
  SystemRepo-->>Caller: blocked with evidence, or retired
```

## Annotated workflow steps

1. SystemRepo validates the release and looks up its accepted declaration. A repeated call for a retired release returns its recorded status.
   - [`retireRelease.ts:84–89`](../../../packages/system-worker/src/SystemRepo/retireRelease/retireRelease.ts#L84-L89) — checks the durable marker before resolving the accepted declaration.
2. ServiceChain reports active admission, admitted commands awaiting an outcome, pending deliveries and executor state. An idle inspection fences its own registration generation before replying.
   - [`reconcileReleaseUse.ts:73–76`](../../../packages/system-worker/src/SystemRepo/releaseUse/reconcileReleaseUse.ts#L73-L76) — calls the addressed Chain with the release version and registration ID.
   - [`makeChainReleaseWork.ts:112–123`](../../../packages/system-worker/src/SystemRepo/releaseUse/makeChainReleaseWork.ts#L112-L123) — rechecks the admission revision before dropping an idle local grant.
3. Each registered read owner reports overlapping reads by method. SystemRepo checks the physical Durable Object ID. An unreachable owner remains a blocker, including a projection with the same logical name in a different namespace.
   - [`reconcileReleaseUse.ts:80–82`](../../../packages/system-worker/src/SystemRepo/releaseUse/reconcileReleaseUse.ts#L80-L82) — inspects the registration generation on the addressed read owner.
   - [`reconcileReleaseUse.ts:105–106`](../../../packages/system-worker/src/SystemRepo/releaseUse/reconcileReleaseUse.ts#L105-L106) — preserves the registration when the physical owner cannot be verified.
4. SystemRepo rechecks the current registrations and executable dependencies in one synchronous transaction. A still-executable extension can pin a command destination. An authored read can pin an exact method even when the active read count is zero. Each `sessionAccess.aggregateApis` alias pins the provider's entire declared API until the last dependent caller release retires.
   - [`getReleaseDependencies.ts:60-75`](../../../packages/core/src/system/getReleaseDependencies.ts#L60-L75) — expands the Actor callback and alias into read dependencies on all provider methods.
   - [`retireRelease.ts:51–66`](../../../packages/system-worker/src/SystemRepo/retireRelease/retireRelease.ts#L51-L66) — combines observed blockers with currently registered generations before the marker write.
5. A blocked release stays available. Once retirement commits, a Chain or read owner requesting a fresh grant receives `owner-release-retired`. A completed admission remains available through retained or published history.
   - [`SystemRepo.ts:659-668`](../../../packages/system-worker/src/SystemRepo/SystemRepo.ts#L659-L668) — checks the marker inside registration before accepting a new use.
   - [`admitExternalContinuation.ts:107–115`](../../../packages/system-worker/src/ServiceChain/admitExternalContinuation.ts#L107-L115) — resolves the original serviceIndex when the pending assignment is absent or its continuation is already admitted.
   - [`admitExternalContinuation.ts:109–116`](../../../packages/system-worker/src/AggregateChain/admitExternalContinuation.ts#L109-L116) — resolves the original aggregateIndex on the equivalent Aggregate path.

When a System instance first accepts an authored Aggregate or Service name,
SystemRepo reserves that name for its family in synchronous Durable Object KV
in the catalog registration transaction. Deployment preflight checks incoming
names against those reservations. Both direct and hosted registration recheck
the reservations at commit. The keys survive retirement and catalog pruning.

Deployment preflight rejects a candidate that would let an executable caller issue a command or read against a retired release. Catalog acceptance checks the candidate again before retaining its snapshot or changing the selected hash. An older accepted snapshot stays available for historical lookup.

- [`preflightAcceptedSystemSpec.ts:84–112`](../../../packages/system-worker/src/SystemRepo/preflightAcceptedSystemSpec.ts#L84-L112) — checks durable retirement markers and the catalog associated with unfinished Agent initialization before writes.
- [`registerSystemSpecTx.ts:141–145`](../../../packages/system-worker/src/SystemRepo/registerSystemSpec/registerSystemSpecTx.ts#L141-L145) — checks executable dependencies in the same transaction that can retain a new catalog row.
