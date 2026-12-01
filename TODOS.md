# Todos

All first-party tests and their infrastructure were removed on 2026-10-07.
The coverage work below remains deferred until the testing convention is settled;
historical results describe the deleted suites, not current runnable checks.

## Telemetry and admission removal — deferred verification

[Plan 143](wiki/plans/143-plan-optional-effect-telemetry.md) owns the remaining
hosted-provider arrival/indexing proof. The former SQL logId lookup and backend
error inspection work is superseded; do not restore those APIs or a SQL fallback.

[Plan 222](wiki/plans/222-plan-remove-system-log-repo-and-admission-audit.md) removes
SystemLogRepo and mandatory admission auditing, preserving actual authentication,
claims/identity validation, authorization and optional source-owned diagnostics.
All of that removal's source/runtime/configuration/documentation checks remain
explicitly deferred. Keep its verification separate from hosted-provider proof;
perform no reset, deployed-data deletion or deployment without authorization.

## Zerospin Cloud — Instance secrets for customer-owned R2 buckets

**Deferred Cloud work.** Team Chatroom’s hosted Team release needs to copy attachments into a bucket in the customer’s Cloudflare account. The implementation belongs in the Cloud repository’s Instance settings and release deployment path. The [external work handbook](docs/content/handbook/external-work.md#access-an-app-owned-r2-bucket-from-a-team-release) describes the customer flow, local binding and signed S3 calls.

- [ ] **Cloud Instance settings:** let a customer configure the R2 endpoint and bucket, set or replace the bucket-scoped access key pair as secrets, and grant the Team release access within that Instance. Retain secret values server-side and keep them out of browser reads, deployment bundles, logs and retained operation payloads.
- [ ] **Cloud release deployment:** carry the Team release’s read grant for `user@1.ownsOriginal` into its private InstanceRouter binding. Resolve the declared names against the addressed Instance and install configuration and Worker secret bindings on the authorized release. Check for missing grants or values before activating the candidate. Report the missing name while the serving release stays usable.
- [ ] **Hosted verification:** deploy the Team release with a test customer bucket in a separate Cloudflare account and download a completed Team copy through the app. Verify that a different Instance or an ungranted release cannot obtain the credentials.

## Other deferred work

- Research whether Actor and Agent selection declarations should use read projections; contract read projections leave selection APIs and their model-version bindings unchanged.
- Establish a developer-friendly testing convention: named Vitest specs beside their source, integration tests named by behavior, visible local setup, and one `pnpm nx run <project>:test` command. Use `it.effect` for Effect-native tests. Avoid standalone fixture runners and per-scenario checks.
- Verify that transport preserves decoded application values across every supported RPC boundary, including signatures and authentication claims. Application-facing APIs should use decoded types; test round trips for supported non-JSON values and explicitly identify unsupported values. Check persistence and hashing separately from transport.
- Decide whether aggregate-version invalidation should also prevent pull-based catch-up. Explicit VAR execution can pull retained history while AC excludes invalidated destinations from pushes. VAR alarms no longer subscribe to AC.
- Audit the other fanout owners and subscribers for correct delivery, durable acknowledgement, and failure/resume logic; verify queue/subscriber `RpcTarget` getters, `.receive(rows)` delivery, and matching `IFanoutRepo<NAME, SUBSCRIBER>` / `IFanoutSubscriberRepo<QUEUE>` implementations.
- Standardize queue-table delivery-progress fields on `acknowledged*` names during [the storage table review](./wiki/plans/151-plan-storage-table-review.md), qualifying the domain position, such as `acknowledgedAggregateIndex`. Preserve the distinction from admission/execution positions, allocation counters and recipient-local committed checkpoints; add no acknowledgement columns solely to satisfy naming.
- Replace fanout's persisted failure/resume gates with automatic later retries for typed delivery errors and defects, as recorded in [the replay subscriber review](./wiki/reviews/storage-tables/aggregate-chain-aggregate-version-repos.md). Keep acknowledged progress unchanged on failure, let healthy subscribers continue, attempt each failed subscriber once per drain, and renew durable alarm recovery. Add no deployment-reset gate or persisted retry counters.
- Add log alerts for framework failures, including fanout typed errors and defects. Keep delivery recovery independent of alert configuration or delivery.
- Distinguish non-retryable authentication and authorization admission failures from retryable transport failures. Surface explicit denials to the session and stop automatic retries under unchanged credentials/access until reauthentication, an access change, or explicit recovery; preserve the pending command journal. Business admission-guard refusals are durable command outcomes and settle through normal reconciliation.
- Add explicit operator export, recovery, and reset tooling for a corrupt aggregate active-command journal that may contain the only durable copy of unpushed commands.
- Implement and verify the exact-lock database initialization crash protocol:
  1. Serialize first acquisition by exact identity inside the user-bound root and durably insert the immutable catalog locator before creating mutable replica state.
  2. Derive or allocate the physical database location before that insert without opening a second candidate database. Every retry that observes the locator must reopen exactly that location and must never allocate a replacement.
  3. Bootstrap the exact database idempotently in one transaction that writes its schema receipt, exact identity, canonical lock/spec bytes, and initial ready snapshot together.
  4. Resume an empty or wholly uninitialized located database after interruption. Preserve bytes and fail manual-clear-required for a non-empty database whose receipt or identity does not match; never infer, overwrite, or automatically delete it.
  5. Test restart after the locator commit but before database creation, after opening but before the bootstrap transaction commits, after bootstrap commits but before acquisition returns, and during concurrent same-identity acquisition. Every case must retain one locator, one physical database, and one initialized exact Repo.
- Add focused model-replica coverage:
  1. Add typechecks proving exact current and historical version-to-attribute inference for both authoritative models and replicas.
  2. Test distinct source/replica identity, source rows without `deletedAt`, replica rows with nullable `deletedAt`, immutable `sourceModel` and literal `serviceName`, historical deletion-state preservation, and replication from a live authoritative resource with `deletedAt: null` initialization.
  3. Test rejection of replicas in service registries, service-owned source objects directly in aggregate registries, one source object owned by multiple services, mismatched replica service/source references, service replication contracts, and ordinary aggregate mutations against replicas.
  4. Test exact nested replication resource identity, compatible-version normalization, and renamed service-model adapters that cannot be preempted by an unrelated same-name aggregate model.
  5. Test two related authoritative service models whose replica refs resolve by exact source-table alias across schema, relation, and selection construction, while unrelated and name-only table matches still fail.
  6. Test historical session selection so service session models remain authoritative under `Model.isReplica` and omit replica metadata from own keys/spread/JSON, while aggregate replicas retain direct `serviceName`, retain canonical direct `sourceModel` provenance while selecting the explicit replica model version, and include `deletedAt`.
  7. Preserve end-to-end deletion lifecycle coverage for physical service deletion, aggregate replica tombstone retention, same-ID recreation, and ledger-owned retry/resume behavior.
- Add deferred authored-definition verification:
  1. Verify caller-input snapshot isolation and canonical or opaque leaf identity for authored factories.
  2. Test replica direct getters, non-enumerability, assignment resistance, one-shot branding, canonical discrimination, spread and JSON omission, and the enumerable structural aggregate-source exception used by system-worker.
  3. Add readonly typechecks while preserving current literal, generic, and version inference.
- Add deferred authored-session and singular-guard verification without adding production test seams:
  1. Add typechecks for inline `Effect.fn` guard inference across payload, the owner's complete `db.query` surface, authored claims versus aggregate `userId`, and exact Context requirements propagated through aggregate/service session definition constructors and `makeSystem()`.
  2. Test direct canonical contract entries, command-name/key equality, defensive snapshotting, and singular optional guards.
  3. Test direct authored-session selection, exact selected contract/model versions, aggregate and service version requirements, model graphs including self refs, and exact authored release identity retention.
  4. Test local selected-version validation and guard rejection before command-id allocation, timestamping, session indexing, journaling, optimism, or push; include synchronous read-only Context services and `guard-must-be-synchronous` suspension rejection.
  5. Test authoritative session rejection after successful local guarding, pushed and direct aggregate rejection, independent service delivery without aggregate guard execution, exact preservation of already-local failures, and final empty deltas without active optimism or aggregate-forward outbox work.
  6. Test server-side adaptation from the selected session contract version to the aggregate contract version while retained command bytes and provenance remain unchanged.
  7. Run Core, React, session, SDK, system-worker, session-adapter, and Shopping Nx typechecks and `git diff --check`; implement the applicable Workerd and browser coverage after settling the testing convention.
- Enforce deterministic `makeAggregateContractRelease()` programs:
  1. Prohibit direct ambient nondeterminism such as `Date`, `Date.now()`, `Math.random()`, `crypto.randomUUID()`, and equivalent wall-clock or random global reads inside contract programs.
  2. Require every durable identity and business timestamp to be carried in the validated command payload or deterministically derived from it; framework-owned execution/application time remains injected by the executor.
  3. Investigate enforcement at the contract authoring/build boundary, such as static analysis or a focused lint rule around programs passed to `makeAggregateContractRelease()`; its current Effect service type alone cannot prevent direct JavaScript global access.
  4. Add negative fixtures proving prohibited programs fail the chosen enforcement gate and semantic re-execution fixtures proving the same retained payload reproduces durable identities.
- When documenting CommandChain reconciliation, use the term **“anti-entropy, not retry”** for forward and back catch-up of resolved `IChainedCommand`s. Preserve the distinction that convergence learns an already-resolved command rather than re-executing it. Design context: Codex thread `01a058c0-d43e-71b3-ab7e-bf2597c06c26`.
- Add some abstractions so that the Worker files in all the examples are simpler.
- When Node is upgraded from 24, check whether the `tslib` dependency can be removed.

## Spec 086 — deferred tests and verification

Per the user's instructions, leave all further test work in TODO.
Retain the historical observed results in
[Spec 086](./wiki/archive/specs/086-spec-standalone-sessions-and-test-organization.md#implementation-record).

1. Complete any remaining standalone journal and Chromium acceptance coverage
   listed in the spec, including failure, reset, ownership, and recovery races.
2. Resume the full test-review backlog only when requested: current backup
   lifecycle; SystemApi/GatewayApi/AggregateSessionApi; schema families; Core
   mutation/model contracts; React/mocks/DevTools/Shopping; runtime suffixes;
   session/RPC/delivery scheduling; Studio RepoExplorer and remaining hotspots.
   Preserve the recorded completed dispositions rather than repeating them.
3. After adopting the testing convention, restore applicable invariant coverage.
   Run relevant Nx source typechecks, lint, and non-rewriting formatting after
   subsequent changes.
4. Finish QRK verification once its unrelated blockers are resolved: Library
   typechecks/declaration build (Effect rc.111/rc.112 and generator errors),
   Studio typecheck/lint/build and authenticated user/page isolation (currently
   blocked by removed live-session API imports, including `makeZerospinApp`).
   Preserve Library's no-tests policy; use manual checks there.
5. Verify Studio's production assets after its full build succeeds. Library
   persistence/reset and development/production-preview worker assets, and
   Studio development worker assets, already passed manual checks.

## Spec and plan closeout — deferred work

The 2026-09-20 closeout archives superseded or implemented specs and plans
without claiming all checks passed. Historical results stay in those records;
old failures are not confirmed current failures until rechecked. Product tests
and repairs remain deferred. Later replacement designs supersede their earlier
requirements; unrelated changes alone do not establish completion.

1. Correct obsolete aggregate-base promotion descriptions in
   [aggregate admission](./wiki/architecture/server/admitAggregateCommands.md),
   [aggregate execution](./wiki/architecture/server/executeAggregateCommand.md),
   and [AggregateChain comments](./packages/system-worker/src/AggregateChain/AggregateChain.ts).
   [Plan 075](./wiki/archive/plans/075-plan-configured-aggregate-base-versions.md)
   is superseded by explicit aggregate-version selection and deployed-version
   membership. Do not restore desired/applied base promotion or its tests.
2. Check and repair the twelve existing broken documentation links recorded by
   [Plan 085](./wiki/archive/plans/085-plan-single-socket-aggregate-session-admission.md#implementation-and-verification--2026-09-20).
   Recount against current files rather than assuming the historical list is
   unchanged. Repair the Graft installation's missing
   `@nanonets/graft/dist/claude/init.js` module, then refresh its graph. The
   startup failure was reproduced during this closeout review.
3. Within the existing [Spec 086 review backlog](#spec-086--deferred-tests-and-verification),
   reconcile [Plan 072's browser acceptance matrix](./wiki/archive/handoffs/072-plan-shared-indexeddb-backups-and-session-handoff.md#acceptance-matrix)
   against current runtime/session ownership: takeover and visibility races,
   dispatch/commit/reply uncertainty, backup restoration and journal identity,
   independent keys, and offline/emitted-asset recovery. Preserve recorded
   passing scenarios; verify only remaining applicable gaps rather than
   recreating removed Provider APIs or duplicating the standalone backlog.
4. Use the same Spec 086 verification workstream for applicable broader checks
   carried from Plans 068, 072, 075, and 085 and Specs 074, 077, 079, and 080.
   Recheck Shopping lifecycle-fixture aggregate/service generic assignability
   reported by Plan 085, current Shopping build/browser/preview acceptance,
   and relevant Core/session/React/DevTools/CLI/system-worker checks. Resolve
   current Nx targets when that work resumes. Old OPFS, makeMountedSession,
   configured-base, and app-bound API failures are historical, not instructions
   to restore superseded code. Plan 085's four passing Shopping Workerd tests
   supersede Spec 079's earlier Workerd blocker. Ordered seed submission is
   explicitly superseded and has no follow-up requirement.

## Annotated complexity hotspots after `makeSystem`

SCC 3.7.0 complexity measured from the current source files on 2026-09-01:

The transaction formerly inside `applyAggregateActorCommand.ts` now lives in
[`applyAggregateActorCommandTx.ts`](./packages/core/src/aggregateSession/applyAggregateActorCommand/applyAggregateActorCommandTx/applyAggregateActorCommandTx.ts);
the measurements below predate that extraction.

| Complexity | File                                                                                                                                                  |
| ---------: | ----------------------------------------------------------------------------------------------------------------------------------------------------- |
|        160 | [`bootstrapAggregateSession.ts`](./packages/browser/src/bootstrapAggregateSession.ts)                                                                 |
|        135 | [`AggregateProjectionRepo/catchup.ts`](./packages/system-worker/src/AggregateProjectionRepo/catchup/catchup.ts)                                       |
|        125 | [`primitiveMaps.ts`](./packages/shapes/src/primitiveMaps.ts)                                                                                          |
|         53 | [`defineModel.ts`](./packages/core/src/models/defineModel.ts)                                                                                         |
|        589 | [`makeModelVersion.ts`](./packages/core/src/models/make/makeModelVersion.ts)                                                                          |
|        110 | [`AggregateVersionRepo/execute.ts`](./packages/system-worker/src/AggregateVersionRepo/execute/execute.ts)                                             |
|        106 | [`prepareReplayAppliedMutation.ts`](./packages/core/src/contracts/prepareReplayAppliedMutation.ts)                                                    |
|        103 | [`bootstrapServiceSession.ts`](./packages/browser/src/bootstrapServiceSession.ts)                                                                     |
|         93 | [`makeDrizzleRelationsFromTables.ts`](./packages/core/src/drizzle/make/makeDbConfig/makeDrizzleRelationsFromTables/makeDrizzleRelationsFromTables.ts) |
|         92 | [`encodeAppliedMutation.ts`](./packages/core/src/contracts/encodeAppliedMutation.ts)                                                                  |
|        629 | [`makeAggregateContractRelease.ts`](./packages/core/src/contracts/make/makeAggregateContractRelease.ts)                                               |
|         88 | [`applyAggregateActorCommand.ts`](./packages/core/src/aggregateSession/applyAggregateActorCommand/applyAggregateActorCommand.ts)                      |
|         86 | [`makeLiveQuery.ts`](./packages/live-query/src/makeLiveQuery.ts)                                                                                      |
|         84 | [`SessionsLogsRoute.tsx`](./packages/devtools/src/sessions/sessions/sessionId/logs/SessionsLogsRoute.tsx)                                             |
|         72 | [`ZerospinDevtools.tsx`](./packages/devtools/src/ZerospinDevtools.tsx)                                                                                |

## Versioned actors — deferred verification

Implementation verification is deferred at the maintainer's request because of concurrent WIP. Do not treat this cutover as verified.

- Run scoped Nx typechecks for core, SDK, browser, React, system-worker, CLI consumers, and Shopping after the WIP settles; defer unit and Workerd coverage until the testing convention is settled.
- Carry applicable assertion expectations and type inference requirements into future tests after settling the testing convention.
- Cover two actors with distinct Clerk identities/accounts and independent authentication shapes, actor-owned capability adapters, explicit refusals, omitted-model visibility, exact model registration, dependency requirements, and session compatibility.
- Cover preflight, synchronous optimism, admission, authoritative execution, pending replay, internal provisioning, and mixed-actor batches without identity leakage.
- Cover exact historical actor resolution, unsupported/tampered provenance, identical selection paths in different named views, and durable refusal reconciliation.
- Inspect changed command/session/replica schemas and perform the documented empty-storage cutover before running against existing state. No storage has been reset by this implementation.

### Actor naming and service actor cutover — 2026-09-22

The subsequent actor naming/service ownership cutover has scoped verification:
core and worker actor tests, SDK exports, actor projection/snapshot isolation,
and service actor admission/replay tests. This does not close the broader actor
or flat-command verification backlogs above and below.

- Reconcile remaining broad-suite failures in owner-layer guards, aggregate
  session renewal, worker authentication/storage/guard fixtures, and the session
  program fixture before claiming repository-wide validation.
- Existing storage still needs the documented empty-storage cutover; this task
  did not reset it.

## Flat command rows — deferred tests and verification

Deferred at the maintainer's request on 2026-09-21. Implementation is retained;
historical test results remain recorded, and the cutover is not fully verified. The combined run was
blocked by concurrent versioned-selection changes, and the isolated validation
run was stopped. Resume against the integrated implementation after that work
settles; do not treat earlier passing subsets as final validation.

- Finish and run the eleven-schema audit: all physical tables named `commands`, direct command fields, `id` uniqueness, domain positions, date columns, encoded payloads, and no whole-command `command`/`output`, admission `canonicalBytes`, or redundant queue-position columns. Keep selected storage restricted to selected fields and private delivery metadata.
- Run admission coverage for identical receipts, conflicting payload/authentication/versions, repeated IDs within a batch, retained admission refusals, and rollback without position gaps. Preserve declared-input comparison reconstructed from columns.
- Exercise aggregate/service execution through publication and selection: success, failure, duplicates, conflicts, gaps, hashes, cold activation, resumed delivery, immutable comparison excluding delivery metadata, and atomic resource/command/projection progress. Verify explicit outbound construction and private failure filtering.
- Run outbox bounds and exact-page acknowledgement tests using domain positions, including concurrent appends and failed delivery. Verify alarm recovery uses the renamed queue identities.
- Exercise browser local success/failure, admission before completion, rollback/replay, renewed sessions, snapshot reconciliation, incompatible-backup reset/restoration, and DevTools queries/display. Assert one authoritative stored `pushIndex`, preserved local provenance, distinct domain positions, and optimism retained until selected completion.
- Run Nx `ts` and `lint` for core, system-worker, browser, and DevTools with dependencies and affected consumer typechecks. Defer Workerd coverage until the testing convention is settled. Finish changed-file formatting and final diff review, preserving unrelated WIP.

Changed server schemas require empty storage at rollout; implementation has not
deleted databases or added conversion migrations. `projectionState` retains
source cursors and the previous selected resource graph, with no command copy or
replacement fingerprint. Its role is diagrammed in
[aggregate admission](./wiki/architecture/server/admitAggregateCommands.md#projection-state-and-command-rows).

## Plans 005/007 — deferred acceptance verification

Archived on 2026-09-23 at the maintainer's request after reviewing the current
implementation. Archival does not claim acceptance checks passed. Historical
failures in the plans must be rechecked against current source before treating
them as current blockers. No application storage was reset.

1. [Plan 005](wiki/archive/plans/005-plan-scoped-command-validation-and-yieldable-errors.md): finish the applicable declaration inference/scope proofs, runtime/JSON boundary audit, snapshot isolation and rollback cases, sequential pending-prefix admission, duplicate/interruption recovery, and ordered authoritative guard/savepoint acceptance checks. Exhaustive aggregate failure implementation coverage remains deferred; Plan 007 supersedes failure adapters.
2. [Plan 007](wiki/archive/plans/007-plan-failure-recognition.md): complete integrated recognition, serialization, delivery/replay, and persisted recovery checks. Recheck the recorded definition JSON-error assertions, Shopping fixture IDs, SDK export inventory, and worker execution-guard fixture failures without assuming the historical failures persist.
3. Run the applicable scoped Nx typecheck/lint/build checks against the integrated checkout, resolve current targets, and record actual results. Defer test coverage until the testing convention is settled. Preserve unrelated WIP and the existing empty-storage requirements. Repair any implementation defects those checks reveal without restoring superseded APIs or compatibility paths.

## Specs 001/002/004 — deferred verification

Archived on 2026-09-23 after reviewing current implementation and superseding
plans. Preserve historical test records; recheck old failures before treating
them as current. Do not restore superseded guard, error, or selection APIs.

1. [Spec 001](wiki/archive/specs/001-spec-command-guards-and-execution-services.md): verify applicable version-owned replication, snapshot-ahead enrollment, tombstones, empty deltas, duplicate/gap handling, publication retry, interleaved materialization, and snapshot/reconnect recovery. Use Plan 005's current guard/admission design for its overlapping acceptance checks.
2. [Spec 002](wiki/archive/specs/002-spec-typed-business-failures-and-rpc-envelopes.md): carry remaining integrated error/RPC/telemetry verification through the Plan 005/007 backlog above; retain provenance and telemetry-failure isolation checks. Plain-object runtime errors and version-adapter acceptance cases are superseded.
3. [Spec 004](wiki/archive/specs/004-spec-drizzle-actor-selections.md): complete any outstanding browser/DO SQLite selection and handshake-isolation acceptance checks; recheck the historical React mock-session lifecycle failure before claiming broader validation. Respect the current prohibition on Shopping browser verification.
