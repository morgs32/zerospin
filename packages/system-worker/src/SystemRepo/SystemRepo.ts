/*
 * System-worker annotation:
 * Defines the static SystemRepo Durable Object shell and local storage wiring.
 * Public RPC methods delegate to same-named Effect functions in method folders.
 */
import { VersionSchema } from '@zerospin/core/declaration/VersionSchema';
import type { IAggregateId } from '@zerospin/core/models/types';
import { ServicePositiveIndexSchema } from '@zerospin/core/serviceSession/ServiceSocketProtocolSchema';
import { hashSystemSpec } from '@zerospin/core/system/hashSystemSpec';
import {
  OwnerReleaseIdentitySchema,
  OwnerReleaseSchema,
  SYSTEM_WORKER_STORAGE_LAYOUT,
  systemWorkerStorageLayoutMismatch,
  type IOwnerRelease,
  type IOwnerReleaseIdentity,
  type IReviewedCatalog,
} from '@zerospin/core/system/ownerReleaseDeployment';
import { RepoTypeSchema } from '@zerospin/core/system/RepoTypeSchema';
import { SystemSpecSchema } from '@zerospin/core/system/SystemSpecSchema';
import type { IRepoType, ISystemSpec } from '@zerospin/core/system/types';
import { readRpcEnvelope } from '@zerospin/core/utils/readRpcEnvelope';
import {
  makeZerospinError,
  mapParseError,
  type IAnyError,
  type IZerospinErrorJson,
} from '@zerospin/error';
import type { IRpcEnvelope } from '@zerospin/logger';
import { DurableObject, env } from 'cloudflare:workers';
import { eq, sql } from 'drizzle-orm';
import * as Effect from 'effect/Effect';
import type * as Exit from 'effect/Exit';
import type * as ManagedRuntime from 'effect/ManagedRuntime';
import * as Schema from 'effect/Schema';
import * as Semaphore from 'effect/Semaphore';
import { isEqual, mapValues } from 'es-toolkit';

import { ExpectedAgentInstallation } from '../agentRepo/agentRuntimeTypes.js';
import { aggregateAgentRepoMigratableDORepoConfig } from '../AggregateAgentRepo/aggregateAgentRepoMigratableDORepoConfig.js';
import type { IHostedDeploymentAttempt } from '../hostedDeploymentAttempt.js';
import { preflightRepoStorage } from '../makeMigratableDORepo/initializeMigratableSchema.js';
import { makeMigratableDORepo } from '../makeMigratableDORepo/makeMigratableDORepo.js';
import { makeMigratableDORepoConfig } from '../makeMigratableDORepo/makeMigratableDORepoConfig.js';
import { makeRecoveryRegistry } from '../makeRecoveryRegistry/makeRecoveryRegistry.js';

import './registerRepo/systemRepoNamespaces.js';
import {
  makeWorkerRpcEnvelope,
  runWorkerInvocation,
} from '../runWorkerInvocation/runWorkerInvocation.js';
import { serviceAgentRepoMigratableDORepoConfig } from '../ServiceAgentRepo/serviceAgentRepoMigratableDORepoConfig.js';
import { requireWorkerVersion } from '../workerConfiguration/requireWorkerVersion.js';
import {
  frameworkWorkerRuntime,
  readExecutingSystemSpec,
  readServingSystemSpec,
  runWorkerPromise,
} from '../workerConfiguration/workerConfiguration.js';

import type { ScheduledAdmissionCommit } from './commitScheduledAdmission/commitScheduledAdmission.js';
import {
  AgentCatalogSelectionSchema,
  getAcceptedSystemSpec,
} from './getAcceptedSystemSpec/getAcceptedSystemSpec.js';
import { getAggregateIds } from './getAggregateIds/getAggregateIds.js';
import { getExecutableOwnerSpec } from './getExecutableOwnerSpec/getExecutableOwnerSpec.js';
import { getHostedSystemSpec } from './getHostedSystemSpec/getHostedSystemSpec.js';
import { getRepoRegistrations } from './getRepoRegistrations/getRepoRegistrations.js';
import { handleFetch } from './handleFetch/handleFetch.js';
import { makeFetchFailureResponse } from './handleFetch/makeFetchFailureResponse.js';
import { hasAggregate } from './hasAggregate/hasAggregate.js';
import {
  findHostedOwnerSpec,
  HostedReleaseRequestSchema,
  type IHostedReleaseScope,
} from './hostedCatalog.js';
import {
  decodeHostedDeployment,
  hostedDeployment,
  readPendingHostedSpec,
  recoverableOwnerInitialization,
} from './hostedDeployment/hostedDeployment.js';
import {
  initialize,
  initializeOwners,
  ownerStartupAttemptKey,
} from './initialize/initialize.js';
import {
  hasPendingAgentSubscriptionCleanup,
  retireAgentSubscriptions,
} from './initialize/retireAgents.js';
import {
  AGGREGATE_BRANCH_STORAGE_KEY,
  preflightAcceptedSystemSpec,
  SERVICE_BRANCH_STORAGE_KEY,
  SYSTEM_REPO_PREFLIGHT_PREFIX,
} from './preflightAcceptedSystemSpec.js';
import { preflightRegisteredStorage } from './preflightRegisteredStorage.js';
import { preflightRepoRegistrations } from './preflightRepoRegistrations.js';
import {
  enrollRegisteredSelections,
  hasPendingSelectionEnrollment,
  registerAggregate,
} from './registerAggregate/registerAggregate.js';
import { registerHostedRepo } from './registerHostedRepo/registerHostedRepo.js';
import { registerRepo } from './registerRepo/registerRepo.js';
import { readAcceptedSystemSpecs } from './registerSystemSpec/readAcceptedSystemSpecs.js';
import {
  hasPendingAgentInstallation,
  recordFailedAggregateAgentInstallation,
  type IAgentInstallation,
} from './registerSystemSpec/recordAgentInstallations.js';
import {
  decodeSystemSpecRegistration,
  registerSystemSpec,
} from './registerSystemSpec/registerSystemSpec.js';
import { prepareSystemSpecRegistration } from './registerSystemSpec/registerSystemSpecTx.js';
import { reconcileReleaseUse } from './releaseUse/reconcileReleaseUse.js';
import {
  registeredReleaseUses,
  releaseUseKey,
  ReleaseUseRegistration,
  resolveReleaseUseOwner,
  type IReleaseUseRegistration,
} from './releaseUse/releaseUse.js';
import {
  hasAcceptedSystemSpec,
  readCurrentSystemSpecHash,
} from './requireAcceptedSystemSpec.js';
import {
  isReleaseClosed,
  isReleaseRetired,
} from './retireRelease/retiredRelease.js';
import {
  recoverReleaseRetirements,
  retireRelease,
} from './retireRelease/retireRelease.js';
import { hasPendingReleaseRetirement } from './retireRelease/selectionRetirement.js';
import { selectionReadinessKey } from './selectionReadiness.js';
import { createSessionWebSocketTicket } from './sessionWebSocketTickets/createSessionWebSocketTicket.js';
import type { ISessionAdmission } from './sessionWebSocketTickets/SessionAdmissionSchema.js';
import {
  PENDING_OWNER_INITIALIZATION,
  systemRepoDbConfig,
  type IOwnerInitialization,
} from './systemRepoDbConfig.js';
import { systemRepoName } from './systemRepoName.js';

export type {
  IReleaseRetirementBlocker,
  IReleaseRetirementResult,
} from './retireRelease/retireRelease.js';

export const ARCHIVE_BACKED_AGGREGATE_HISTORY_KEY =
  'archive-backed-aggregate-history';
export const SYSTEM_WORKER_STORAGE_LAYOUT_KEY = 'system-worker-storage-layout';
export const USER_BOUND_ACTOR_STORAGE_KEY = 'user-bound-actor-projections';
export const ORDINARY_CONTINUATION_STORAGE_KEY =
  'ordinary-continuation-command-history';

const serviceBuildRelease = Schema.Struct({
  serviceName: Schema.NonEmptyString,
  serviceVersion: VersionSchema,
});
const serviceBuildAcceptance = Schema.Struct({
  ...serviceBuildRelease.fields,
  specHash: Schema.String.check(Schema.isPattern(/^[a-f0-9]{64}$/u)),
  buildId: Schema.NonEmptyString,
  previousBuildId: Schema.NullOr(Schema.NonEmptyString),
});
const serviceExecution = Schema.Struct({
  ...serviceBuildRelease.fields,
  serviceIndex: ServicePositiveIndexSchema,
});
const repoRegistration = Schema.Struct({
  registration: Schema.Struct({
    repoType: RepoTypeSchema.pick(
      RepoTypeSchema.literals.filter(type => type !== 'SystemRepo'),
    ),
    repoName: Schema.NonEmptyString,
    tableNames: Schema.Array(Schema.String),
  }),
  systemSpecHash: OwnerReleaseIdentitySchema.fields.specHash,
  agentInstallation: Schema.optionalKey(ExpectedAgentInstallation),
});
const acceptedSystemSpecSelection = Schema.Union([
  Schema.Undefined,
  OwnerReleaseIdentitySchema.fields.specHash,
  AgentCatalogSelectionSchema,
  OwnerReleaseSchema,
]);

interface IHostedReadIdentity {
  credential: string;
  scope: IHostedReleaseScope;
  versionId: string;
}

function decodeOwnerRelease(input: IOwnerRelease) {
  return Schema.decodeUnknownEffect(OwnerReleaseSchema)(input, {
    onExcessProperty: 'error',
  }).pipe(
    mapParseError({
      code: 'owner-release-invalid',
      prefix: 'Invalid owner release',
    }),
  );
}

function decodeReleaseUseRegistration(input: IReleaseUseRegistration) {
  return Schema.decodeUnknownEffect(ReleaseUseRegistration)(input, {
    onExcessProperty: 'error',
  }).pipe(
    mapParseError({
      code: 'release-use-registration-invalid',
      prefix: 'Invalid release use registration',
    }),
  );
}

function registrationSnapshot(
  registrations: Effect.Success<ReturnType<typeof preflightRepoRegistrations>>,
) {
  return registrations.map(({ repoType, repoName, tableNames }) => ({
    repoType,
    repoName,
    tableNames,
  }));
}

function hasRetainedCatalogRows(
  db: Parameters<typeof preflightAcceptedSystemSpec>[0]['db'],
) {
  const tables = db.all<{ name: string }>(sql`
    SELECT name FROM sqlite_master WHERE type = 'table'
      AND name IN ('repos', 'acceptedSystemSpecs', 'aggregates')
  `);
  return tables.some(
    ({ name }) =>
      db.all(sql`SELECT 1 FROM ${sql.identifier(name)} LIMIT 1`).length > 0,
  );
}

function hasAggregateBranchCheckpointStorage(
  db: Parameters<typeof preflightAcceptedSystemSpec>[0]['db'],
) {
  // An unmarked catalog is safe only when its retained declarations and
  // registrations both prove it has never owned affected Aggregate storage.
  const { acceptedSystemSpecs, aggregates, repos } = systemRepoDbConfig.schema;
  return (
    db.get(sql`SELECT 1 FROM ${aggregates} LIMIT 1`) === undefined &&
    db.get(sql`SELECT 1 FROM ${repos} WHERE repoType IN
        ('AggregateChain', 'AggregateVersionChain', 'AggregateVersionRepo') LIMIT 1`) ===
      undefined &&
    db.get(sql`SELECT 1 FROM ${acceptedSystemSpecs}
        WHERE json_type(spec, '$.aggregates') IS NOT 'object'
           OR EXISTS (SELECT 1 FROM json_each(spec, '$.aggregates'))
        LIMIT 1`) === undefined
  );
}

function catalogHasNoOwners(
  db: Parameters<typeof preflightAcceptedSystemSpec>[0]['db'],
) {
  const { acceptedSystemSpecs, aggregates } = systemRepoDbConfig.schema;
  return (
    db.get(sql`SELECT 1 FROM ${aggregates} LIMIT 1`) === undefined &&
    db.get(sql`SELECT 1 FROM ${acceptedSystemSpecs} WHERE
      json_type(spec, '$.services') IS NOT 'object' OR json_type(spec, '$.aggregates') IS NOT 'object'
      OR EXISTS (SELECT 1 FROM json_each(spec, '$.services'))
      OR EXISTS (SELECT 1 FROM json_each(spec, '$.aggregates')) LIMIT 1`) ===
      undefined
  );
}

/** Retained owners can provision their first Chain between preflight and promotion. */
function readSystemWorkerStorageLayout(
  db: Parameters<typeof preflightAcceptedSystemSpec>[0]['db'],
  storage: DurableObjectStorage,
) {
  const stored = storage.kv.get<string>(SYSTEM_WORKER_STORAGE_LAYOUT_KEY);
  if (stored === SYSTEM_WORKER_STORAGE_LAYOUT || !hasRetainedCatalogRows(db)) {
    return SYSTEM_WORKER_STORAGE_LAYOUT;
  }
  const { repos } = systemRepoDbConfig.schema;
  const empty =
    db.get(sql`SELECT 1 FROM ${repos} LIMIT 1`) === undefined &&
    catalogHasNoOwners(db);
  return empty ? SYSTEM_WORKER_STORAGE_LAYOUT : (stored ?? null);
}

const preflightWorkerStorage = Effect.fn('SystemRepo.preflightWorkerStorage')(
  function* (props: {
    db: Parameters<typeof preflightAcceptedSystemSpec>[0]['db'];
    storage: DurableObjectStorage;
    systemId: string;
  }) {
    const { db, storage, systemId } = props;
    const { kv } = storage;
    if (hasRetainedCatalogRows(db)) {
      if (kv.get(ORDINARY_CONTINUATION_STORAGE_KEY) !== true) {
        return yield* makeZerospinError({
          code: 'recorded-command-storage-reset-required',
          message:
            'Ordinary continuations require fresh command history storage. This SystemRepo retains an earlier catalog.',
        });
      }
      if (kv.get(ARCHIVE_BACKED_AGGREGATE_HISTORY_KEY) !== true) {
        return yield* makeZerospinError({
          code: 'aggregate-history-storage-incompatible',
          message:
            'Archive-backed Aggregate history requires fresh storage. This SystemRepo retains a catalog from before adoption.',
        });
      }
      if (
        kv.get(AGGREGATE_BRANCH_STORAGE_KEY) !== true &&
        !hasAggregateBranchCheckpointStorage(db)
      ) {
        return yield* makeZerospinError(
          'aggregate-branch-storage-reset-required',
        );
      }
      if (kv.get(SERVICE_BRANCH_STORAGE_KEY) !== true) {
        return yield* makeZerospinError(
          'service-branch-storage-reset-required',
        );
      }
      if (
        kv.get(USER_BOUND_ACTOR_STORAGE_KEY) !== true &&
        !hasUserBoundActorStorage(db)
      ) {
        return yield* makeZerospinError(
          'actor-user-projection-storage-reset-required',
        );
      }
    }
    const layout = readSystemWorkerStorageLayout(db, storage);
    if (layout !== SYSTEM_WORKER_STORAGE_LAYOUT) {
      return yield* systemWorkerStorageLayoutMismatch('SystemRepo', layout);
    }
    return yield* preflightRepoRegistrations({ db, systemId });
  },
);

/** Prior owners can create materializations until cutover, even without a current actor registration. */
function hasUserBoundActorStorage(
  db: Parameters<typeof preflightAcceptedSystemSpec>[0]['db'],
) {
  const { repos } = systemRepoDbConfig.schema;
  return (
    db.get(sql`SELECT 1 FROM ${repos} WHERE repoType IN (
      'ServiceVersionRepo', 'AggregateVersionRepo', 'ServiceVersionChain', 'AggregateVersionChain',
      'ServiceActorVersionRepo', 'AggregateActorVersionRepo', 'ServiceActorChain', 'AggregateActorChain',
      'ServiceActorCommandArchive', 'AggregateActorCommandArchive',
      'ServiceActorExposedArchive', 'AggregateActorExposedArchive'
    ) LIMIT 1`) === undefined && catalogHasNoOwners(db)
  );
}

// Reopening this fixed schema runs the normal startup checks without provisioning
// tables or writing layout markers. Missing evidence must never trigger a repair on inspect.
function hasHostedCatalog(storage: DurableObjectStorage) {
  const { kv } = storage;
  return (
    kv.get(SYSTEM_WORKER_STORAGE_LAYOUT_KEY) === SYSTEM_WORKER_STORAGE_LAYOUT &&
    kv.get(AGGREGATE_BRANCH_STORAGE_KEY) === true &&
    kv.get(SERVICE_BRANCH_STORAGE_KEY) === true &&
    kv.get(ARCHIVE_BACKED_AGGREGATE_HISTORY_KEY) === true &&
    kv.get(ORDINARY_CONTINUATION_STORAGE_KEY) === true &&
    kv.get(USER_BOUND_ACTOR_STORAGE_KEY) === true &&
    storage.sql
      .exec(
        "SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'applied_migrations'",
      )
      .toArray().length === 1
  );
}

const SystemRepoBase: ReturnType<
  typeof makeMigratableDORepo<
    typeof DurableObject<Cloudflare.Env>,
    { systemId: string },
    typeof systemRepoDbConfig,
    'SYSTEM_REPO',
    ManagedRuntime.ManagedRuntime.Services<typeof frameworkWorkerRuntime>
  >
> = makeMigratableDORepo(DurableObject<Cloudflare.Env>, {
  repoType: 'SystemRepo',
  managedRuntime: frameworkWorkerRuntime,
  runInvocation: runWorkerInvocation,
  encodeRpcOutcome: makeWorkerRpcEnvelope,
  namespaceBinding: 'SYSTEM_REPO',
  deferPreflight: (workerEnv, storage) =>
    workerEnv.ZEROSPIN_DEPLOYMENT_BOOTSTRAP === true ||
    (Boolean(workerEnv.ZEROSPIN_HOSTED_DEPLOYMENT_KEY) &&
      !hasHostedCatalog(storage)),
  preflight: ({ db, storage, key }) =>
    preflightWorkerStorage({ db, storage, systemId: key.systemId }).pipe(
      Effect.andThen(
        preflightAcceptedSystemSpec({
          db,
          kv: storage.kv,
          candidate: env.ZEROSPIN_HOSTED_DEPLOYMENT_KEY
            ? undefined
            : readExecutingSystemSpec,
          openingCatalog: true,
          hasAggregateBranchStorage:
            storage.kv.get(AGGREGATE_BRANCH_STORAGE_KEY) === true,
          hasServiceBranchStorage:
            storage.kv.get(SERVICE_BRANCH_STORAGE_KEY) === true,
        }),
      ),
      Effect.asVoid,
      // The native RPC boundary retains the Error message across isolates.
      Effect.catch(error =>
        Effect.die(
          new Error(
            `${SYSTEM_REPO_PREFLIGHT_PREFIX}${error.code}: ${error.message}`,
          ),
        ),
      ),
    ),
  migratableDORepoConfig: makeMigratableDORepoConfig({
    migrations: [],
    ...systemRepoName,
    abbreviation: null,
    dbConfig: systemRepoDbConfig,
  }),
});

export class SystemRepo extends SystemRepoBase {
  readonly recoveryRegistry = makeRecoveryRegistry(this.repoAlarms);

  /** Require the configured singleton identity before common Repo initialization. */
  constructor(ctx: DurableObjectState, workerEnv: Cloudflare.Env) {
    super(ctx, workerEnv);
    this.recoveryRegistry.register(
      'retireAgentSubscriptions',
      retireAgentSubscriptions({
        db: this.db,
        systemId: this.key.systemId,
        kv: this.ctx.storage.kv,
      }),
      () => hasPendingAgentSubscriptionCleanup(this.db),
    );
    this.recoveryRegistry.register(
      'enrollRegisteredSelections',
      enrollRegisteredSelections({ db: this.db, kv: this.ctx.storage.kv }),
      () => hasPendingSelectionEnrollment(this.ctx.storage.kv),
    );
    this.recoveryRegistry.register(
      'retireSelectionConsumers',
      recoverReleaseRetirements({ db: this.db, storage: this.ctx.storage }),
      () => hasPendingReleaseRetirement(this.ctx.storage.kv),
    );
    this.recoveryRegistry.register(
      'initializeOwners',
      Effect.gen({ self: this }, function* () {
        const pending = recoverableOwnerInitialization(this.ctx.storage.kv);
        if (!pending) return;
        const { hosted } = pending;
        if (hosted) {
          yield* Effect.promise(() => this.#awaitHostedReadiness(hosted));
          return;
        }
        // A candidate can be registered before Cloudflare assigns its executable.
        if (this.env.ZEROSPIN_DEPLOYMENT_BOOTSTRAP === true) return;
        const system = this.env.ZEROSPIN_HOSTED_DEPLOYMENT_KEY
          ? undefined
          : readExecutingSystemSpec();
        if (system && system.hash !== pending.hash) return;
        yield* initializeOwners({
          ...(system && { system }),
          observed: pending,
          joinOwnerStartup: this.#joinOwnerStartup,
          recoveryRegistry: this.recoveryRegistry,
          systemId: this.key.systemId,
          db: this.db,
          kv: this.ctx.storage.kv,
        });
      }),
      () => recoverableOwnerInitialization(this.ctx.storage.kv) !== undefined,
    );
  }

  // Owner startup is shared across all entry points. Agent retries keep their
  // own request generation and cannot extend an in-flight owner attempt.
  readonly #ownerStartup = new Map<
    string,
    Promise<Exit.Exit<IOwnerInitialization, IAnyError | IZerospinErrorJson>>
  >();

  readonly #joinOwnerStartup = (
    pending: IOwnerInitialization,
    startup: Effect.Effect<
      IOwnerInitialization,
      IAnyError | IZerospinErrorJson,
      unknown
    >,
  ) =>
    Effect.gen({ self: this }, function* () {
      const key = ownerStartupAttemptKey(pending);
      let work = this.#ownerStartup.get(key);
      if (!work) {
        if (
          !isEqual(
            this.ctx.storage.kv.get(PENDING_OWNER_INITIALIZATION),
            pending,
          )
        ) {
          return yield* makeZerospinError('system-spec-not-accepted');
        }
        work = runWorkerPromise(Effect.exit(startup)).finally(() =>
          this.#ownerStartup.delete(key),
        );
        this.#ownerStartup.set(key, work);
        this.ctx.waitUntil(work);
      }
      const result = yield* Effect.promise(() => work);
      return yield* result;
    });

  readonly #catalogWrite = Semaphore.makeUnsafe(1);

  // An alarm and the deployment RPC can observe the same pending catalog.
  // Join only that attempt so a stalled predecessor never blocks its replacement.
  readonly #hostedReadiness = new Map<string, Promise<readonly string[]>>();

  #awaitHostedReadiness(
    attempt: IHostedDeploymentAttempt,
    system?: ISystemSpec,
  ) {
    const key = JSON.stringify([attempt.acceptanceOrder, attempt.attemptId]);
    const running = this.#hostedReadiness.get(key);
    if (running) return running;
    const readiness = runWorkerPromise(
      initializeOwners({
        systemId: this.key.systemId,
        db: this.db,
        kv: this.ctx.storage.kv,
        recoveryRegistry: this.recoveryRegistry,
        ...(system ? { system } : {}),
        attempt,
        joinOwnerStartup: this.#joinOwnerStartup,
      }),
    ).finally(() => this.#hostedReadiness.delete(key));
    this.#hostedReadiness.set(key, readiness);
    return readiness;
  }

  /** Mark the storage layouts established by this runtime. */
  override onRepoStartup(): Effect.Effect<
    void,
    IAnyError | IZerospinErrorJson
  > {
    return Effect.sync(() => {
      if (this.ctx.storage.kv.get(USER_BOUND_ACTOR_STORAGE_KEY) !== true) {
        this.ctx.storage.kv.put(USER_BOUND_ACTOR_STORAGE_KEY, true);
      }
      if (this.ctx.storage.kv.get(AGGREGATE_BRANCH_STORAGE_KEY) !== true) {
        this.ctx.storage.kv.put(AGGREGATE_BRANCH_STORAGE_KEY, true);
      }
      if (this.ctx.storage.kv.get(SERVICE_BRANCH_STORAGE_KEY) !== true) {
        this.ctx.storage.kv.put(SERVICE_BRANCH_STORAGE_KEY, true);
      }
      if (
        this.ctx.storage.kv.get(SYSTEM_WORKER_STORAGE_LAYOUT_KEY) !==
        SYSTEM_WORKER_STORAGE_LAYOUT
      ) {
        this.ctx.storage.kv.put(
          SYSTEM_WORKER_STORAGE_LAYOUT_KEY,
          SYSTEM_WORKER_STORAGE_LAYOUT,
        );
      }
      if (
        this.ctx.storage.kv.get(ARCHIVE_BACKED_AGGREGATE_HISTORY_KEY) !== true
      ) {
        this.ctx.storage.kv.put(ARCHIVE_BACKED_AGGREGATE_HISTORY_KEY, true);
      }
      if (this.ctx.storage.kv.get(ORDINARY_CONTINUATION_STORAGE_KEY) !== true) {
        this.ctx.storage.kv.put(ORDINARY_CONTINUATION_STORAGE_KEY, true);
      }
    });
  }

  /** Run native WebSocket admission once with this Repo's durable ownership. */
  override async fetch(request: Request): Promise<Response> {
    return runWorkerPromise(
      runWorkerInvocation(
        handleFetch({
          activate: this.activate,
          request,
          db: this.db,
          systemId: this.key.systemId,
          env: this.env,
        }),
      ),
      { signal: request.signal },
    ).catch(makeFetchFailureResponse);
  }

  async initialize(expectedVersionId?: string) {
    return runWorkerPromise(
      requireWorkerVersion(
        expectedVersionId,
        this.env.ZEROSPIN_VERSION_METADATA?.id,
      ).pipe(
        Effect.tap(Effect.promise(this.activate)),
        Effect.andThen(
          initialize({
            explicitRetry: expectedVersionId === undefined,
            joinOwnerStartup: this.#joinOwnerStartup,
            systemId: this.key.systemId,
            db: this.db,
            kv: this.ctx.storage.kv,
            recoveryRegistry: this.recoveryRegistry,
          }),
        ),
        makeWorkerRpcEnvelope,
      ),
    );
  }

  /** Retain one validated admission tuple; disclose its one-use secret only after commit. */
  async createSessionWebSocketTicket(props: { admission: ISessionAdmission }) {
    const { admission } = props;

    return runWorkerPromise(
      createSessionWebSocketTicket({
        activate: this.activate,
        db: this.db,
        admission,
      }).pipe(effect => makeWorkerRpcEnvelope(effect)),
    );
  }

  // Re-read the live tables and ledger even when the serving Repo is warm.
  // Repeating this effect inside the write gate closes the inspection gap.
  readonly #preflightServingStorage = preflightRepoStorage({
    ctx: this.ctx,
    db: this.db,
    dbConfig: this.dbConfig,
    migrations: SystemRepoBase.migratableDORepoConfig.migrations,
    isBootstrapped: false,
  }).pipe(
    Effect.andThen(
      preflightWorkerStorage({
        db: this.db,
        storage: this.ctx.storage,
        systemId: this.key.systemId,
      }),
    ),
  );

  // A cold child may be finishing startup and waiting for registration.
  // Inspect it outside the SystemRepo gate, then recheck the local catalog
  // inside the gate. Each child repeats its SQL check under its own gate.
  readonly #preflightDeploymentStorage = (candidate: ISystemSpec | undefined) =>
    this.#preflightServingStorage.pipe(
      Effect.tap(registrations =>
        preflightRegisteredStorage({
          db: this.db,
          registrations,
          candidate,
        }),
      ),
      Effect.map(registrationSnapshot),
    );

  // A serving owner may open its first Chain during inspection. If the
  // registry moved, release the gate before contacting children again.
  // Keep the original candidate and reviewed pins through every pass.
  #commitReviewedStorage<E, R>(props: {
    candidate: ISystemSpec | undefined;
    registrations: ReturnType<typeof registrationSnapshot> | undefined;
    commit: Effect.Effect<void, E, R>;
  }) {
    const { candidate, commit } = props;
    return Effect.gen({ self: this }, function* () {
      const run = Effect.runPromiseExitWith(yield* Effect.context<R>());
      let reviewed = props.registrations;
      while (true) {
        const decision = yield* Effect.promise(() =>
          this.ctx.blockConcurrencyWhile(() =>
            run(
              this.#preflightServingStorage.pipe(
                Effect.flatMap(current =>
                  reviewed && !isEqual(registrationSnapshot(current), reviewed)
                    ? Effect.succeed(false)
                    : commit.pipe(Effect.as(true)),
                ),
              ),
            ),
          ),
        ).pipe(this.#catalogWrite.withPermits(1));
        if (yield* decision) return;
        reviewed = yield* this.#preflightDeploymentStorage(candidate);
      }
    });
  }

  /** Only the private Instance entrypoint can attest the provider state of a hosted deployment. */
  async hostedDeployment(key: string, input: unknown) {
    if (
      !this.env.ZEROSPIN_HOSTED_DEPLOYMENT_KEY ||
      key !== this.env.ZEROSPIN_HOSTED_DEPLOYMENT_KEY
    ) {
      throw new Error('hosted-deployment-unauthorized');
    }
    let command = decodeHostedDeployment(input);
    let candidate: ISystemSpec | undefined;
    let reviewed: ReturnType<typeof registrationSnapshot> | undefined;
    if (
      command.action === 'inspect' ||
      command.action === 'begin' ||
      command.action === 'commit'
    ) {
      // Cold inspection must never provision the catalog or stamp a migration ledger.
      if (
        !hasHostedCatalog(this.ctx.storage) &&
        hasRetainedCatalogRows(this.db)
      ) {
        return {
          status: 'incompatible',
          reason: 'Installed Instance Worker requires a runtime upgrade.',
        } as const;
      }
      candidate =
        command.action === 'commit'
          ? readPendingHostedSpec(this.ctx.storage.kv, command.attemptId)
          : command.spec;
      reviewed = await runWorkerPromise(
        this.#preflightDeploymentStorage(candidate).pipe(
          Effect.catch(error =>
            'code' in error &&
            error.code === 'system-worker-storage-layout-incompatible'
              ? Effect.succeed(undefined)
              : Effect.fail(error),
          ),
        ),
      );
      if (!reviewed) {
        const reason = 'Installed Repo storage requires a runtime upgrade.';
        if (command.action !== 'commit') {
          return { status: 'incompatible', reason } as const;
        }
        // Use the ordered receipt path so a repeated commit keeps its original decision.
        const { attemptId, acceptanceOrder } = command;
        command = { action: 'fail', attemptId, acceptanceOrder, reason };
      }
    }
    if (command.action === 'begin') {
      const { spec } = command;
      if (!hasHostedCatalog(this.ctx.storage)) {
        // Reject a cold candidate before startup can provision tables or stamp markers.
        const checked = await runWorkerPromise(
          preflightAcceptedSystemSpec({
            db: this.db,
            kv: this.ctx.storage.kv,
            candidate: () => spec,
            hasAggregateBranchStorage: false,
            hasServiceBranchStorage: false,
          }).pipe(Effect.result),
        );
        if (checked._tag === 'Failure') {
          return {
            status: 'incompatible',
            reason: checked.failure.message,
          } as const;
        }
      }
      await this.awaitStartup();
    }
    return hostedDeployment({
      command,
      db: this.db,
      kv: this.ctx.storage.kv,
      systemId: this.key.systemId,
      // Keep the validated cutover current through the alarm write and synchronous commit.
      commitWithRecovery: persist =>
        runWorkerPromise(
          this.#commitReviewedStorage({
            candidate,
            registrations: reviewed,
            commit: Effect.sync(persist).pipe(
              this.repoAlarms.commitWithRecovery,
            ),
          }),
        ),
      awaitReadiness: (system, attempt) =>
        this.#awaitHostedReadiness(attempt, system),
    });
  }

  /** Register the candidate declaration and verified owner pins together. */
  async registerSystemSpec(props: {
    spec: ISystemSpec;
    ownerReleases?: readonly IOwnerReleaseIdentity[];
    reviewed?: IReviewedCatalog | undefined;
  }) {
    if (this.env.ZEROSPIN_HOSTED_DEPLOYMENT_KEY) {
      throw new Error('Hosted registration requires an ordered deployment');
    }
    const { spec, ownerReleases = [], reviewed } = props;
    const { db, ctx } = this;
    const { kv } = ctx.storage;
    // A cold catalog must reject an invalid candidate before activation can
    // provision tables or stamp markers. Recheck under the write gate below.
    const checked = await runWorkerPromise(
      decodeSystemSpecRegistration({
        spec,
        ownerReleases,
        reviewed,
        systemId: this.key.systemId,
      }).pipe(
        Effect.flatMap(candidate =>
          this.#preflightDeploymentStorage(candidate.spec).pipe(
            Effect.tap(() =>
              prepareSystemSpecRegistration({
                ...candidate,
                kv,
                db: hasRetainedCatalogRows(db) ? db : undefined,
              }),
            ),
            Effect.map(registrations => ({ candidate, registrations })),
          ),
        ),
        makeWorkerRpcEnvelope,
      ),
    );
    if (checked.result._tag === 'Failure') {
      return { result: checked.result, telemetry: checked.telemetry };
    }
    const { candidate, registrations } = checked.result.success;
    await this.activate();
    return runWorkerPromise(
      this.#commitReviewedStorage({
        candidate: candidate.spec,
        registrations,
        commit: registerSystemSpec({
          ...candidate,
          kv,
          db,
          commitWithRecovery: this.repoAlarms.commitWithRecovery,
        }),
      }).pipe(makeWorkerRpcEnvelope),
    );
  }

  #activateReleaseUse = Effect.fn('SystemRepo.activateReleaseUse')(
    function* (
      this: SystemRepo,
      props: {
        hosted: IHostedReadIdentity | undefined;
        registration: IReleaseUseRegistration;
      },
    ) {
      const { hosted, registration } = props;
      if (hosted === undefined) return yield* Effect.promise(this.activate);
      if (
        !this.env.ZEROSPIN_HOSTED_DEPLOYMENT_KEY ||
        hosted.credential !== this.env.ZEROSPIN_HOSTED_DEPLOYMENT_KEY
      ) {
        return yield* makeZerospinError('release-use-registration-invalid');
      }
      const { scope, versionId } = hosted;
      if (
        !Schema.is(HostedReleaseRequestSchema)({ scope, versionId }) ||
        !isEqual(scope.release, registration.release) ||
        registration.repoType === 'AggregateChain' ||
        registration.repoType === 'ServiceChain'
      ) {
        return yield* makeZerospinError('release-use-registration-invalid');
      }
      yield* Effect.promise(this.activate);
      if (
        !(yield* findHostedOwnerSpec(
          this.db,
          this.ctx.storage.kv,
          scope,
          versionId,
        ))
      ) {
        return yield* makeZerospinError('release-use-registration-invalid');
      }
    }.bind(this),
  );

  async registerReleaseUse(
    input: IReleaseUseRegistration,
    hosted?: IHostedReadIdentity,
  ): Promise<IRpcEnvelope<void, IZerospinErrorJson>> {
    return runWorkerPromise(
      Effect.gen({ self: this }, function* () {
        const registration = yield* decodeReleaseUseRegistration(input);
        const address = yield* resolveReleaseUseOwner({
          env: this.env,
          systemId: this.key.systemId,
          registration,
        });
        if (!address) {
          return yield* makeZerospinError('release-use-registration-invalid');
        }
        yield* this.#activateReleaseUse({ hosted, registration });
        const { storage } = this.ctx;
        // The VersionRepo and Actor Repo entries also need per-instance
        // readiness before opening application reads.
        if (
          registration.repoType !== 'AggregateChain' &&
          registration.repoType !== 'ServiceChain' &&
          storage.kv.get(selectionReadinessKey(registration.release)) !==
            undefined
        ) {
          yield* getExecutableOwnerSpec({
            db: this.db,
            kv: storage.kv,
            systemId: this.key.systemId,
            release: registration.release,
            aggregateId:
              'aggregateId' in address ? address.aggregateId : undefined,
          });
        }
        return yield* storage.transactionSync(() => {
          if (isReleaseClosed(storage.kv, registration.release)) {
            return Effect.fail(makeZerospinError('owner-release-retired'));
          }
          storage.kv.put(releaseUseKey(registration), registration);
          return Effect.void;
        });
      }).pipe(effect => makeWorkerRpcEnvelope(effect)),
    );
  }

  /** Retain the Chain's inspection generation for work already proved by its private drain. */
  async registerChainDrain(input: IReleaseUseRegistration) {
    return runWorkerPromise(
      Effect.gen({ self: this }, function* () {
        const registration = yield* decodeReleaseUseRegistration(input);
        if (
          (registration.repoType !== 'AggregateChain' &&
            registration.repoType !== 'ServiceChain') ||
          !(yield* resolveReleaseUseOwner({
            env: this.env,
            systemId: this.key.systemId,
            registration,
          }))
        ) {
          return yield* makeZerospinError('release-use-registration-invalid');
        }
        yield* Effect.promise(this.activate);
        const { storage } = this.ctx;
        return yield* storage.transactionSync(() => {
          if (isReleaseRetired(storage.kv, registration.release)) {
            return Effect.fail(makeZerospinError('owner-release-retired'));
          }
          storage.kv.put(releaseUseKey(registration), registration);
          return Effect.void;
        });
      }).pipe(makeWorkerRpcEnvelope),
    );
  }

  async releaseReleaseUse(
    input: IReleaseUseRegistration,
    hosted?: IHostedReadIdentity,
  ) {
    return runWorkerPromise(
      Effect.gen({ self: this }, function* () {
        const registration = yield* decodeReleaseUseRegistration(input);
        // Chain registrations cover durable work after the caller exits.
        // Only pinned reads end by explicit release.
        if (
          registration.repoType === 'AggregateChain' ||
          registration.repoType === 'ServiceChain' ||
          !(yield* resolveReleaseUseOwner({
            env: this.env,
            systemId: this.key.systemId,
            registration,
          }))
        ) {
          return yield* makeZerospinError('release-use-registration-invalid');
        }
        yield* this.#activateReleaseUse({ hosted, registration });
        this.ctx.storage.transactionSync(() => {
          this.ctx.storage.kv.delete(releaseUseKey(registration));
        });
      }).pipe(effect => makeWorkerRpcEnvelope(effect)),
    );
  }

  async reconcileReleaseUse(release: IOwnerRelease) {
    return runWorkerPromise(
      Effect.gen({ self: this }, function* () {
        if (!Schema.is(OwnerReleaseSchema)(release)) {
          return yield* makeZerospinError('release-use-registration-invalid');
        }
        yield* Effect.promise(this.activate);
        const { storage } = this.ctx;
        return yield* reconcileReleaseUse(
          storage,
          registeredReleaseUses(storage.kv, release),
        );
      }).pipe(effect => makeWorkerRpcEnvelope(effect)),
    );
  }

  /** Commit retirement of one accepted Aggregate or Service release across all its owners. */
  async retireRelease(input: IOwnerRelease) {
    return runWorkerPromise(
      decodeOwnerRelease(input).pipe(
        Effect.tap(Effect.promise(this.activate)),
        Effect.flatMap(release =>
          retireRelease({
            db: this.db,
            storage: this.ctx.storage,
            release,
            commitWithRecovery: this.recoveryRegistry.commitWithRecovery,
          }),
        ),
        makeWorkerRpcEnvelope,
      ),
    );
  }

  /** Publish a verified hosted build under a previously accepted Service declaration. */
  async acceptServiceBuild(props: typeof serviceBuildAcceptance.Type) {
    return runWorkerPromise(
      Effect.gen({ self: this }, function* () {
        if (!Schema.is(serviceBuildAcceptance)(props)) {
          return yield* makeZerospinError('service-build-input-invalid');
        }
        yield* Effect.promise(this.activate);
        const {
          serviceName,
          serviceVersion,
          specHash,
          buildId,
          previousBuildId,
        } = props;
        const table = this.schema.acceptedSystemSpecs;
        const row = this.db
          .select()
          .from(table)
          .where(eq(table.hash, specHash))
          .get();
        if (row === undefined) {
          return yield* makeZerospinError('system-spec-not-accepted');
        }
        const { spec } =
          yield* systemRepoDbConfig.tables.acceptedSystemSpecs.decodeRow(row);
        const declaration =
          spec.services[serviceName]?.releases?.[serviceVersion];
        if (declaration === undefined) {
          return yield* makeZerospinError('service-build-release-not-accepted');
        }
        if (Object.keys(declaration.external).length !== 0) {
          return yield* makeZerospinError(
            'service-build-external-operations-unsupported',
          );
        }
        const storage = this.ctx.storage;
        const key = JSON.stringify([
          'acceptedServiceBuild',
          serviceName,
          serviceVersion,
        ]);
        return yield* storage.transactionSync(() => {
          const accepted = storage.kv.get<string>(key) ?? null;
          if (accepted === buildId) return Effect.succeed(buildId);
          if (accepted !== previousBuildId) {
            return Effect.fail(
              makeZerospinError('service-build-acceptance-conflict'),
            );
          }
          storage.kv.put(key, buildId);
          return Effect.succeed(buildId);
        });
      }).pipe(makeWorkerRpcEnvelope),
    );
  }

  async readAcceptedServiceBuild(props: typeof serviceBuildRelease.Type) {
    return runWorkerPromise(
      Effect.gen({ self: this }, function* () {
        if (!Schema.is(serviceBuildRelease)(props)) {
          return yield* makeZerospinError('service-build-input-invalid');
        }
        yield* Effect.promise(this.activate);
        const key = JSON.stringify([
          'acceptedServiceBuild',
          props.serviceName,
          props.serviceVersion,
        ]);
        return this.ctx.storage.kv.get<string>(key) ?? null;
      }).pipe(makeWorkerRpcEnvelope),
    );
  }

  /** Bind the Chain occurrence at its first execution, before authored code can run. */
  async startServiceExecution(props: typeof serviceExecution.Type) {
    return runWorkerPromise(
      Effect.gen({ self: this }, function* () {
        if (!Schema.is(serviceExecution)(props)) {
          return yield* makeZerospinError('service-build-input-invalid');
        }
        yield* Effect.promise(this.activate);
        const { serviceName, serviceVersion, serviceIndex } = props;
        const storage = this.ctx.storage;
        const key = JSON.stringify([
          'serviceExecutionBuild',
          serviceName,
          serviceIndex,
        ]);
        return yield* storage.transactionSync(() => {
          const started = storage.kv.get<{
            serviceVersion: number;
            buildId: string;
          }>(key);
          if (started !== undefined) {
            return started.serviceVersion === serviceVersion
              ? Effect.succeed(started.buildId)
              : Effect.fail(
                  makeZerospinError('service-execution-release-mismatch'),
                );
          }
          const buildId = storage.kv.get<string>(
            JSON.stringify([
              'acceptedServiceBuild',
              serviceName,
              serviceVersion,
            ]),
          );
          if (buildId === undefined) {
            return Effect.fail(makeZerospinError('service-build-not-accepted'));
          }
          storage.kv.put(key, { serviceVersion, buildId });
          return Effect.succeed(buildId);
        });
      }).pipe(makeWorkerRpcEnvelope),
    );
  }

  /** Resolve the emitting command's build for a reply without starting any work. */
  async getServiceExecutionBuild(props: typeof serviceExecution.Type) {
    return runWorkerPromise(
      Effect.gen({ self: this }, function* () {
        if (!Schema.is(serviceExecution)(props)) {
          return yield* makeZerospinError('service-build-input-invalid');
        }
        yield* Effect.promise(this.activate);
        const { serviceName, serviceVersion, serviceIndex } = props;
        const key = JSON.stringify([
          'serviceExecutionBuild',
          serviceName,
          serviceIndex,
        ]);
        const started = this.ctx.storage.kv.get<{
          serviceVersion: number;
          buildId: string;
        }>(key);
        if (started === undefined) return null;
        if (started.serviceVersion !== serviceVersion) {
          return yield* makeZerospinError('service-execution-release-mismatch');
        }
        return started.buildId;
      }).pipe(makeWorkerRpcEnvelope),
    );
  }

  /** Compare the proposed SystemSpec to serving storage without accepting it. */
  preflightDeployment(input: ISystemSpec) {
    const { db, ctx } = this;
    return runWorkerPromise(
      Effect.gen(function* () {
        const spec = yield* Schema.decodeUnknownEffect(SystemSpecSchema)(
          input,
          {
            onExcessProperty: 'error',
          },
        ).pipe(
          mapParseError({
            code: 'system-spec-invalid',
            prefix: 'SystemRepo received an invalid deployment candidate',
          }),
        );
        if (hashSystemSpec(spec) !== spec.hash) {
          return yield* makeZerospinError({
            code: 'system-spec-invalid',
            message:
              'The candidate SystemSpec hash does not match its content.',
          });
        }
        const { kv } = ctx.storage;
        return yield* preflightAcceptedSystemSpec({
          db,
          kv,
          candidate: () => spec,
          hasAggregateBranchStorage:
            kv.get(AGGREGATE_BRANCH_STORAGE_KEY) === true,
          hasServiceBranchStorage: kv.get(SERVICE_BRANCH_STORAGE_KEY) === true,
        });
      }).pipe(
        // The local bootstrap reads a SystemRepo snapshot to discover owner
        // pins. Once the CLI binds those Workers, registerSystemSpec checks
        // their live storage before activation or catalog writes.
        Effect.tap(
          this.env.ZEROSPIN_LOCAL_DEVELOPMENT === 'true' &&
            this.env.ZEROSPIN_DEPLOYMENT_BOOTSTRAP === true
            ? this.#preflightServingStorage
            : this.#preflightDeploymentStorage(input),
        ),
        Effect.map(catalog => ({
          ...catalog,
          // The retained catalog passed SystemSpecSchema, including private
          // contracts on every retained subscription, even for retired releases.
          verifiedSubscriptionTimestamps: true as const,
          storageLayout: SYSTEM_WORKER_STORAGE_LAYOUT,
        })),
        makeWorkerRpcEnvelope,
      ),
    );
  }

  /** Read the accepted spec before admission tries to activate any dependent Repos. */
  async hasAcceptedSystemSpec(hash: string): Promise<boolean> {
    await this.activate();
    return hasAcceptedSystemSpec(this.db, hash);
  }

  async getSystemWorkerStorageLayout() {
    return readSystemWorkerStorageLayout(this.db, this.ctx.storage);
  }

  // A serving executable can change before its catalog registration commits.
  async #selectedAgentSpec() {
    const serving = readServingSystemSpec();
    if (serving && serving.hash === readCurrentSystemSpecHash(this.db)) {
      return serving;
    }
    return runWorkerPromise(
      getAcceptedSystemSpec({ db: this.db, selection: undefined }),
    );
  }

  /** Newly created Aggregates and warm Nodes resolve the currently accepted selections. */
  async getSelectedAggregateAgentInstallations(aggregateName: string) {
    await this.activate();
    const spec = await this.#selectedAgentSpec();
    return Object.values(
      mapValues(
        spec?.aggregateAgents[aggregateName] ?? {},
        (installation, agentName) => ({ agentName, ...installation }),
      ),
    );
  }

  /** A cold Chain must leave covered imports and their retries to SystemRepo. */
  async getAggregateAgentInstallationsForStartup(
    aggregateName: string,
    aggregateId: string,
  ) {
    await this.activate();
    const selected =
      await this.getSelectedAggregateAgentInstallations(aggregateName);
    return selected.filter(
      installation =>
        !hasPendingAgentInstallation(this.ctx.storage.kv, {
          aggregateName,
          aggregateId,
          ...installation,
        }),
    );
  }

  async getSelectedServiceAgentInstallations(serviceName: string) {
    await this.activate();
    const spec = await this.#selectedAgentSpec();
    return Object.values(
      mapValues(
        spec?.serviceAgents[serviceName] ?? {},
        (installation, agentName) => ({ agentName, ...installation }),
      ),
    );
  }

  /** Read the current SystemSpec, an exact hash, or the retained declaration of an owner release or selected Agent. */
  async getAcceptedSystemSpec(input?: typeof acceptedSystemSpecSelection.Type) {
    return runWorkerPromise(
      Schema.decodeUnknownEffect(acceptedSystemSpecSelection)(input, {
        onExcessProperty: 'error',
      }).pipe(
        mapParseError({
          code: 'system-spec-invalid',
          prefix: 'Invalid accepted SystemSpec selection',
        }),
        Effect.tap(Effect.promise(this.activate)),
        Effect.flatMap(selection =>
          getAcceptedSystemSpec({ db: this.db, selection }),
        ),
        makeWorkerRpcEnvelope,
      ),
    );
  }

  /** Keep the accepted dispatcher stable until the Chain commits or refuses. */
  async commitScheduledAdmission<A>(
    input: IOwnerRelease,
    admission: ScheduledAdmissionCommit<A>,
  ) {
    return runWorkerPromise(
      Effect.gen({ self: this }, function* () {
        const release = yield* decodeOwnerRelease(input);
        yield* Effect.promise(this.activate);
        return yield* Effect.gen({ self: this }, function* () {
          const spec = yield* getAcceptedSystemSpec({
            db: this.db,
            selection: undefined,
          });
          if (spec === null) {
            return yield* makeZerospinError('system-spec-not-accepted');
          }
          if (isReleaseClosed(this.ctx.storage.kv, release)) {
            return yield* makeZerospinError('owner-release-retired');
          }
          return yield* Effect.promise(() => admission.commit(spec)).pipe(
            Effect.flatMap(readRpcEnvelope),
          );
        }).pipe(this.#catalogWrite.withPermits(1), Effect.uninterruptible);
      }).pipe(makeWorkerRpcEnvelope),
    );
  }

  /** Look up the accepted declaration for fresh use of one exact owner release. */
  async getExecutableOwnerSpec(
    input: IOwnerRelease,
    aggregateId?: string,
  ): Promise<IRpcEnvelope<ISystemSpec | null, IZerospinErrorJson>> {
    return runWorkerPromise(
      decodeOwnerRelease(input).pipe(
        Effect.filterOrFail(
          release =>
            aggregateId === undefined ||
            ('aggregateName' in release &&
              Schema.is(Schema.NonEmptyString)(aggregateId)),
          () => makeZerospinError('owner-release-invalid'),
        ),
        Effect.tap(Effect.promise(this.activate)),
        Effect.flatMap(release =>
          getExecutableOwnerSpec({
            systemId: this.key.systemId,
            aggregateId,
            db: this.db,
            kv: this.ctx.storage.kv,
            release,
          }),
        ),
        makeWorkerRpcEnvelope,
      ),
    );
  }

  async registerHostedRepo(
    credential: string,
    scope: unknown,
    registration: unknown,
    versionId: unknown,
  ) {
    if (
      !this.env.ZEROSPIN_HOSTED_DEPLOYMENT_KEY ||
      credential !== this.env.ZEROSPIN_HOSTED_DEPLOYMENT_KEY
    ) {
      throw new Error('Unrecognized hosted registration issuer');
    }
    return runWorkerPromise(
      makeWorkerRpcEnvelope(
        registerHostedRepo({
          db: this.db,
          kv: this.ctx.storage.kv,
          activate: this.activate,
          systemId: this.key.systemId,
          input: { scope, registration, versionId },
        }),
      ),
    );
  }

  async getHostedSystemSpec(
    credential: string,
    scope: unknown,
    versionId: unknown,
    subscriber?: unknown,
  ) {
    if (
      !this.env.ZEROSPIN_HOSTED_DEPLOYMENT_KEY ||
      credential !== this.env.ZEROSPIN_HOSTED_DEPLOYMENT_KEY
    ) {
      throw new Error('Unrecognized hosted registration issuer');
    }
    return runWorkerPromise(
      makeWorkerRpcEnvelope(
        getHostedSystemSpec({
          db: this.db,
          kv: this.ctx.storage.kv,
          activate: this.activate,
          input: { scope, versionId, subscriber },
        }),
      ),
    );
  }

  /** Observe the Worker that actually executes this addressed Durable Object. */
  getExecutingWorkerVersion() {
    return runWorkerPromise(
      Effect.succeed(this.env.ZEROSPIN_VERSION_METADATA?.id ?? null).pipe(
        effect => makeWorkerRpcEnvelope(effect),
      ),
    );
  }

  /*
   * Repo startup requires its accepted SystemSpec hash before recording its physical instance and table names in SystemRepo.
   * A repeated registration updates table metadata for the same repoType/repoName.
   *
   * 1. Run the bound domain operation.
   */
  async registerRepo(props: typeof repoRegistration.Type) {
    return runWorkerPromise(
      Effect.gen({ self: this }, function* () {
        const { registration, systemSpecHash, agentInstallation } =
          yield* Schema.decodeUnknownEffect(repoRegistration)(props, {
            onExcessProperty: 'error',
          }).pipe(
            mapParseError({
              code: 'system-spec-invalid',
              prefix: 'Invalid Repo registration',
            }),
          );
        yield* Effect.promise(this.activate);
        // A Node can retain an earlier accepted package across unrelated deployments.
        // Its executing selection must match this SystemWorker and the current catalog.
        if (
          registration.repoType === 'AggregateAgentRepo' ||
          registration.repoType === 'ServiceAgentRepo'
        ) {
          const serving = readExecutingSystemSpec();
          if (serving.hash !== readCurrentSystemSpecHash(this.db)) {
            return yield* makeZerospinError('agent-node-deployment-pending');
          }
          const select =
            registration.repoType === 'AggregateAgentRepo'
              ? yield* aggregateAgentRepoMigratableDORepoConfig.nameUtils
                  .parseName(registration.repoName)
                  .pipe(
                    Effect.map(
                      ({ aggregateName, agentName }) =>
                        (spec: ISystemSpec) =>
                          spec.aggregateAgents[aggregateName]?.[agentName] ??
                          null,
                    ),
                  )
              : yield* serviceAgentRepoMigratableDORepoConfig.nameUtils
                  .parseName(registration.repoName)
                  .pipe(
                    Effect.map(
                      ({ serviceName, agentName }) =>
                        (spec: ISystemSpec) =>
                          spec.serviceAgents[serviceName]?.[agentName] ?? null,
                    ),
                  );
          const selected = select(serving);
          if (!isEqual(agentInstallation, selected)) {
            // A removed Node can cold-start its last accepted executable solely to stop.
            if (selected === null && agentInstallation) {
              const { retained } = yield* readAcceptedSystemSpecs(this.db);
              const compiled = retained.find(
                spec => spec.hash === systemSpecHash,
              );
              const latest = Math.max(
                ...retained.map(spec => select(spec)?.agentVersion ?? 0),
              );
              if (
                compiled &&
                isEqual(select(compiled), agentInstallation) &&
                agentInstallation.agentVersion === latest
              ) {
                return latest;
              }
            }
            return yield* makeZerospinError('agent-node-deployment-pending');
          }
        }
        return yield* registerRepo({
          systemSpecHash,
          db: this.db,
          registration,
        });
      }).pipe(makeWorkerRpcEnvelope),
    );
  }

  /** Register Aggregate catalogue membership independently of physical Repo metadata. */
  async registerAggregate(props: {
    aggregateName: string;
    aggregateId: IAggregateId;
  }) {
    return runWorkerPromise(
      Effect.gen({ self: this }, function* () {
        const { aggregateName, aggregateId } =
          yield* Schema.decodeUnknownEffect(
            Schema.Struct({
              aggregateName: Schema.String,
              aggregateId: Schema.String,
            }),
          )(props).pipe(
            mapParseError({
              code: 'aggregate-registration-invalid',
              prefix: 'SystemRepo received an invalid Aggregate identity',
            }),
          );
        yield* Effect.promise(this.activate);
        yield* registerAggregate({
          db: this.db,
          kv: this.ctx.storage.kv,
          systemId: this.key.systemId,
          aggregateName,
          aggregateId,
          commitWithRecovery: this.repoAlarms.commitWithRecovery,
        });
      }).pipe(effect => makeWorkerRpcEnvelope(effect)),
    );
  }

  /** Leave a failed automatic installation available for explicit retry after registration. */
  async recordFailedAggregateAgentInstallation(
    input: Extract<IAgentInstallation, { aggregateId: string }>,
  ) {
    return runWorkerPromise(
      Effect.gen({ self: this }, function* () {
        const installation = yield* Schema.decodeUnknownEffect(
          Schema.Struct({
            ...AgentCatalogSelectionSchema.members[0].fields,
            aggregateId: Schema.NonEmptyString,
          }),
        )(input, { onExcessProperty: 'error' }).pipe(
          mapParseError({
            code: 'aggregate-registration-invalid',
            prefix: 'Invalid failed Aggregate Agent installation',
          }),
        );
        yield* Effect.promise(this.activate);
        const spec = yield* getAcceptedSystemSpec({
          db: this.db,
          selection: undefined,
        });
        if (!spec || !(yield* hasAggregate({ db: this.db, ...installation }))) {
          return yield* makeZerospinError('aggregate-registration-invalid');
        }
        recordFailedAggregateAgentInstallation(
          this.ctx.storage.kv,
          spec,
          installation,
        );
      }).pipe(makeWorkerRpcEnvelope),
    );
  }

  /** List registered aggregate IDs without decoding physical Repo addresses. */
  async getAggregateIds(props: { aggregateName: string }) {
    await this.activate();
    const { aggregateName } = props;
    return runWorkerPromise(
      getAggregateIds({
        db: this.db,
        aggregateName,
      }).pipe(effect => makeWorkerRpcEnvelope(effect)),
    );
  }

  /** Check registration for the exact aggregate name and ID in this system. */
  async hasAggregate(props: {
    aggregateName: string;
    aggregateId: IAggregateId;
  }) {
    await this.activate();
    const { aggregateName, aggregateId } = props;
    return runWorkerPromise(
      hasAggregate({
        db: this.db,
        aggregateName,
        aggregateId,
      }).pipe(effect => makeWorkerRpcEnvelope(effect)),
    );
  }

  /*
   * Secret-key inspection describes this addressed singleton directly, or reads
   * one concrete child Repo kind from its catalog. Child registration rows and
   * stored table-name arrays are validated before returning them.
   *
   * 1. Run the bound domain operation.
   */
  async getRepoRegistrations(props: { repoType: IRepoType }) {
    await this.activate();
    const { repoType } = props;

    // 1 — run getRepoRegistrations with the instance-bound dependencies and encode its RPC outcome
    return runWorkerPromise(
      getRepoRegistrations({
        db: this.db,
        repoTable: systemRepoDbConfig.schema.repos,
        repoType,
        systemId: this.key.systemId,
      }).pipe(effect => makeWorkerRpcEnvelope(effect)),
    );
  }
}
