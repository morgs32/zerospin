# Deferred work

Use [the test guide](tests/README.md) to find current coverage. Check the
remaining gaps against the current implementation before resuming any work.
Earlier failures and partial passes need fresh evidence. Follow the
[storage policy](AGENTS.md#pre-release-hard-cutover) for schema changes.
Deployments, data deletion and resets require separate authorization.

## Work tracked in Linear

- [MOR-665](https://linear.app/morganatwork/issue/MOR-665/investigate-direct-self-hosted-upgrades-with-open-browser-sessions) investigates which npm baselines support a single self-hosted
  deploy while open tabs reconnect and preserve pending work.
- [MOR-664](https://linear.app/morganatwork/issue/MOR-664/verify-hosted-trace-and-log-indexing-when-an-application-needs-it) covers hosted trace and log indexing when a named application
  needs it. Local Grafana checks cover local indexing only. Keep authentication
  and authorization independent of optional telemetry. Leave the SQL log
  lookup and mandatory admission audit retired.
- [MOR-552](https://linear.app/morganatwork/issue/MOR-552/deploy-named-instance-configuration-values-and-secrets-to-declaring) owns named Instance settings and deployment bindings. The System
  is the trust boundary. A release declares the names it uses. The separate
  InstanceRouter grant controls `user@1.ownsOriginal`. Verify an end-to-end
  [Team attachment copy](docs/content/handbook/external-work.md#access-an-app-owned-r2-bucket-from-a-team-release)
  and download with a customer bucket in a separate Cloudflare account.
- [MOR-553](https://linear.app/morganatwork/issue/MOR-553/bind-actor-and-agent-selections-to-compatible-read-fields-and-preserve) covers Actor and Agent read selections. [MOR-554](https://linear.app/morganatwork/issue/MOR-554/give-each-nx-project-with-tests-a-scoped-test-target-and-discover) covers
  project-level Nx test discovery and colocated method specs.
- [MOR-462](https://linear.app/morganatwork/issue/MOR-462/complete-the-bounded-zerospin-storage-table-review) owns the storage review. Qualify queue delivery progress by
  domain position, such as `acknowledgedAggregateIndex`. Keep admission,
  allocation, execution and local checkpoints distinct. Add no column
  solely to satisfy naming.
- [MOR-615](https://linear.app/morganatwork/issue/MOR-615/specify-how-a-hosted-operator-diagnoses-a-failed-fanout-delivery) covers operator diagnosis of failed fanout. [MOR-613](https://linear.app/morganatwork/issue/MOR-613/design-ordered-browser-node-batch-admission-and-recovery-from-a) covers
  ordered browser pushes and recovery after rejection. [MOR-612](https://linear.app/morganatwork/issue/MOR-612/decide-when-a-connected-browser-may-report-a-staged-command-as-saved) covers
  when a connected browser can report a staged command as saved.

## Delivery and browser recovery

- Decide whether invalidating an Aggregate release should also prevent
  explicit pull-based catch-up. Check how current VersionRepos obtain
  retained history and which destinations can still receive pushes.
- Audit fanout queues and subscribers through their `RpcTarget` getters
  and `receive(rows)` calls. Check durable acknowledgement, independence
  of healthy subscribers and alarm recovery after typed errors or defects.
  Check the current [Repo alarm](docs/content/handbook/system-runtime.md#why-work-resumes-after-eviction)
  before changing retry policy. Verify framework failure alerts can fail
  without preventing recovery.
- Surface an explicit authentication or access denial to the session.
  Verify the journal survives, retries stop for unchanged credentials and
  recovery is possible after reauthentication or a change in access.
  Distinguish transport failure from a business refusal in a retained `outcome`.
- Provide operator export, recovery and explicit reset options for a corrupt
  journal that may hold the only copy of an unpushed command.
- Check concurrent first acquisition and crashes against current
  [session storage](docs/content/handbook/session-hosts.md). Concurrent
  opens for one identity must converge on one database under its lease.
  Interrupt after locating storage, before bootstrap commits and before
  returning the initialized Node. A retry must reopen the same location.
  Check atomic initialization of identity, schema and baseline wherever
  they are stored together. Preserve mismatched non-empty storage for
  explicit recovery. Verify offline upgrades preserve original commands.
- Exercise Standalone reset, journal recovery and ownership races in
  Chromium. Check tab takeover and visibility, interruption between dispatch,
  commit and reply, backup restoration, independent keys, offline restart
  and production Worker assets.

## Models and authored behavior

Check which historical replica cases still apply to the current model and
selection APIs before adding coverage. Leave retired APIs out of the runtime.

1. Add typechecks proving exact current and historical version-to-attribute inference for both authoritative models and replicas.
2. Test distinct source/replica identity, source rows without `deletedAt`, replica rows with nullable `deletedAt`, immutable `sourceModel` and literal `serviceName`, historical deletion-state preservation, and replication from a live authoritative resource with `deletedAt: null` initialization.
3. Test rejection of replicas in service registries, service-owned source objects directly in aggregate registries, one source object owned by multiple services, mismatched replica service/source references, service replication contracts, and ordinary aggregate mutations against replicas.
4. Test exact nested replication resource identity, compatible-version normalization, and renamed service-model adapters that cannot be preempted by an unrelated same-name aggregate model.
5. Test two related authoritative service models whose replica refs resolve by exact source-table alias across schema, relation, and selection construction, while unrelated and name-only table matches still fail.
6. Test historical session selection so service session models remain authoritative under `Model.isReplica` and omit replica metadata from own keys/spread/JSON, while aggregate replicas retain direct `serviceName`, retain canonical direct `sourceModel` provenance while selecting the explicit replica model version, and include `deletedAt`.
7. Preserve end-to-end deletion lifecycle coverage for physical service deletion, aggregate replica tombstone retention, same-ID recreation, and ledger-owned retry/resume behavior.

Check authored definitions against current factories.

1. Verify caller-input snapshot isolation and canonical or opaque leaf identity for authored factories.
2. Test replica direct getters, non-enumerability, assignment resistance, one-shot branding, canonical discrimination, spread and JSON omission, and the enumerable structural aggregate-source exception used by system-worker.
3. Add readonly typechecks while preserving current literal, generic, and version inference.

Verify sessions and guards through their public boundaries.

1. Add typechecks for inline `Effect.fn` guard inference across payload, the owner's complete `db.query` surface, authored claims versus aggregate `userId`, and exact Context requirements propagated through aggregate/service session definition constructors and `makeSystem()`.
2. Test direct canonical contract entries, command-name/key equality, defensive snapshotting, and applicable optional guards.
3. Test direct authored-session selection, exact selected contract/model versions, aggregate and service version requirements, model graphs including self-references, and exact authored release identity retention.
4. Check which local refusals precede identity allocation, timestamping, indexing, journaling, optimism and push. Verify synchronous read-only Context services and rejection of suspended guards where synchronous execution is required.
5. Test authoritative rejection after local success, direct and pushed commands, independent Service execution, preservation of local failures and removal of optimism after a final empty delta.
6. Verify version adaptation where supported. Preserve retained command bytes and provenance.

Investigate enforcement of deterministic `makeAggregateContractRelease()` programs.

1. Prohibit direct ambient nondeterminism such as `Date`, `Date.now()`, `Math.random()`, `crypto.randomUUID()`, and equivalent wall-clock or random global reads inside contract programs.
2. Require every durable identity and business timestamp to be carried in the validated command payload or deterministically derived from it. The executor supplies framework time.
3. Investigate enforcement at the contract authoring/build boundary, such as static analysis or a focused lint rule around programs passed to `makeAggregateContractRelease()`. An Effect service type alone cannot prevent direct JavaScript global access.
4. Add negative fixtures proving prohibited programs fail the chosen enforcement gate and semantic re-execution fixtures proving the same retained payload reproduces durable identities.

## Actor, command and storage verification

- Exercise two Actors with distinct accounts, authentication shapes and
  capability adapters. Check refusals, omitted models, exact registration,
  dependencies and session compatibility. Cover preflight, optimism,
  admission, authoritative execution, replay, internal provisioning and
  mixed-Actor batches. Verify isolation for different named views with the
  same selection path, historical Actor resolution and tampered provenance.
- Check selection and handshake isolation on browser and Durable Object
  SQLite. Recheck guard, session renewal, authentication, storage, session
  program and React mock-session fixtures before relying on older failures.
- Audit current `commands` tables for unique identity, direct fields,
  domain positions, dates, encoded payloads and private delivery metadata.
  Check each table's current readers before dropping a field. Verify selected
  rows expose only authorized fields and projection cursors advance with the
  materialized changes.
- Test repeated producer positions, conflicting inputs, duplicates in a
  batch, sequential pending prefixes, interruption and rollback without
  position gaps. Distinguish admission from [original execution and outcome
  retention](docs/content/handbook/command-lifecycle.md). Check ordered
  guards, savepoint rollback and durable refusal reconciliation.
- Trace Aggregate and Service success and failure through publication and
  selection. Include cold activation, duplicate and missing positions,
  hashes, snapshot-ahead enrollment, versioned replication, tombstones,
  empty deltas, interleaved materialization and resumed delivery.
  Check immutable content independently of mutable delivery state.
- Exercise outbox limits, exact page acknowledgements, concurrent appends,
  failed delivery and alarm recovery. Confirm reconciliation can learn an
  existing resolution without executing the original again.
- Verify local failure, rollback, replay, renewal, snapshot recovery and
  incompatible backups. Check DevTools reads, producer `pushIndex`,
  provenance and optimism through selected completion.
- Check declaration inference, scope and snapshot isolation. Follow business
  failures and framework errors through JSON, RPC, delivery, replay and
  persisted recovery. Check provenance and isolation from telemetry failures.
  Recheck definition errors, Shopping fixture IDs, SDK exports and execution
  guard fixtures against current source.

## Integration and maintenance

- Resume the wider test review when requested. Cover backup lifecycle,
  SystemApi, GatewayApi, AggregateSessionApi, schema families, mutation
  contracts, session adapters, delivery scheduling, React, DevTools and
  Studio RepoExplorer where still applicable. Run scoped Nx typechecks,
  lint and builds for affected packages, the CLI and consumers. Check
  Shopping lifecycle types, browser behavior and production preview.
- Recheck QRK Library declaration and type builds, Studio typecheck, lint,
  build and production assets, and authenticated user and page isolation.
  Reassess Effect versions, generator errors and obsolete session imports
  before treating them as blockers. Keep Library verification manual.
- Reassess complexity in session bootstrap, projection catch-up, model and
  contract construction, shape mappings, relations, execution, replay,
  mutation encoding, live queries and DevTools before selecting any refactor.
- Simplify example Worker entrypoints where repeated setup warrants it.
  Recheck the Graft installation if graph refresh still fails to load
  `@nanonets/graft/dist/claude/init.js`. Recheck the `tslib` dependency
  after moving beyond Node 24.
