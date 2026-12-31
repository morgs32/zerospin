import type {
  IDb,
  IDbConfig,
  IDbConfigSchema,
} from '@zerospin/core/drizzle/types';
import type {
  IRepoTableData,
  IRepoType,
  ISystem,
  ISystemConfig,
} from '@zerospin/core/system/types';
import {
  ensureZerospinError,
  prettyUnknownFailure,
  type IAnyError,
  type IErrorJson,
  type IZerospinErrorJson,
} from '@zerospin/error';
import type { IRpcEnvelope } from '@zerospin/logger';
import { runSynchronousExit } from '@zerospin/shapes';
import { env, type DurableObject } from 'cloudflare:workers';
import * as Cause from 'effect/Cause';
import * as Effect from 'effect/Effect';
import * as Exit from 'effect/Exit';
import type * as ManagedRuntime from 'effect/ManagedRuntime';
import invariant from 'tiny-invariant';

import type { IExpectedAgentInstallation } from '../agentRepo/agentRuntimeTypes.js';
import { getSystemSpec } from '../getSystemSpec/getSystemSpec.js';
import { reportWorkerFailure } from '../reportWorkerFailure/reportWorkerFailure.js';
import type {
  IWorkerInvocationRunner,
  IWorkerRpcEncoder,
} from '../runWorkerInvocation/runWorkerInvocation.js';
import { registerRepoWithSystem } from '../SystemRepo/registerRepo/registerRepoWithSystem.js';
import { validateRepoSystemId } from '../SystemRepo/registerRepo/validateRepoSystemId.js';
import {
  getInstanceSystemId,
  resolveReleaseSystemId,
} from '../workerConfiguration/getInstanceSystemId.js';
import { getAuthoredSystemSpecHash } from '../workerConfiguration/workerConfiguration.js';

import { awaitStartup } from './awaitStartup/awaitStartup.js';
import { bindRepoNamespace } from './bindRepoNamespace.js';
import { getRepoTableRows } from './getRepoTableRows/getRepoTableRows.js';
import { makeDurableDb } from './makeDurableDb.js';
import { makeRepoAlarms, type IRepoAlarms } from './makeRepoAlarms.js';
import type { IRepoNameUtils } from './makeRepoNameUtils.js';
import type { IDORepoConfig } from './types.js';

/** Repo factories and consumers augment their own namespace bindings. */
declare global {
  namespace Cloudflare {
    interface IDORepoNamespaces {}
  }
}

/** Bound to the concrete class returned by a backend AgentWorker factory. */
export const agentWorkerConfig = Symbol('agentWorkerConfig');
/** Internal access to committed rows without starting owner recovery. */
export const readCommittedStorage = Symbol('readCommittedStorage');
/** Internal gate for schema, registration and predecessor initialization. */
export const prepareRepoStartup = Symbol('prepareRepoStartup');
/** Normal VersionRepo startup also commits its own finalized prefix. */
export const replayRepoStartup = Symbol('replayRepoStartup');
export function requireAgentWorkerConfig(
  config: IAgentWorkerConfig | undefined,
) {
  if (!config) throw new Error('Agent Repo requires its bound executable');
  return config;
}
export type IAgentWorkerConfig = {
  readonly managedRuntime: ISystemConfig['managedRuntime'];
  readonly system: {
    readonly aggregates: Readonly<
      Record<string, Pick<ISystem['aggregates'][string], 'agents'>>
    >;
    readonly services: Readonly<
      Record<string, Pick<ISystem['services'][string], 'agents'>>
    >;
  };
  readonly systemSpecHash: string | undefined;
};

const IS_BOOTSTRAPPED_KV_KEY = '_isBootstrapped';

/** Shared path-named Durable Object Repo construction and bootstrap lifecycle. */
export type IDORepoBase = abstract new (
  ctx: DurableObjectState,
  env: Cloudflare.Env,
) => DurableObject<Cloudflare.Env, unknown> & Rpc.DurableObjectBranded;

type IDORepoInstance<KEY extends object, CONFIG extends IDbConfig, SERVICES> = {
  readonly [agentWorkerConfig]: IAgentWorkerConfig | undefined;
  readonly key: KEY;
  readonly name: string;
  readonly db: IDb<CONFIG>;
  readonly dbConfig: CONFIG;
  readonly schema: IDbConfigSchema<CONFIG>;
  readonly repoAlarms: IRepoAlarms<SERVICES>;
  alarm(): Promise<void>;
  onAlarm(): Promise<void>;
  onRepoStartup(
    removedAgentVersion?: number,
  ): Effect.Effect<void, IAnyError | IZerospinErrorJson, SERVICES>;
  readonly activate: () => Promise<void>;
  readonly [prepareRepoStartup]: () => Promise<void>;
  [replayRepoStartup](): Effect.Effect<
    void,
    IAnyError | IZerospinErrorJson,
    SERVICES
  >;
  readonly [readCommittedStorage]: Effect.Effect<
    IDb<CONFIG> | null,
    IAnyError | IZerospinErrorJson,
    SERVICES
  >;
  preflightStorage(): Promise<IRpcEnvelope<void, IZerospinErrorJson>>;
  awaitStartup(): Promise<IRpcEnvelope<void, never>>;
  getRepoTableRows(props: {
    tableName: string;
  }): Promise<
    IRpcEnvelope<
      IRepoTableData,
      IErrorJson<Effect.Error<ReturnType<typeof getRepoTableRows>>>
    >
  >;
};

export type IDORepoClass<
  BASE extends IDORepoBase,
  KEY extends object,
  CONFIG extends IDbConfig,
  BINDING extends keyof Cloudflare.IDORepoNamespaces,
  SERVICES,
> = {
  readonly [agentWorkerConfig]: IAgentWorkerConfig | undefined;
  readonly getRepo: (props: {
    key: Parameters<IRepoNameUtils<KEY>['makeName']>[0];
  }) => Effect.Effect<
    ReturnType<Cloudflare.IDORepoNamespaces[BINDING]['getByName']>,
    Effect.Error<ReturnType<IRepoNameUtils<KEY>['makeName']>>
  >;
  new (
    ctx: DurableObjectState,
    env: Cloudflare.Env,
  ): IDORepoInstance<KEY, CONFIG, SERVICES> & InstanceType<BASE>;
};

export type IDORepoProps<
  KEY extends object,
  CONFIG extends IDbConfig,
  BINDING extends keyof Cloudflare.IDORepoNamespaces,
  SERVICES,
> = {
  namespaceBinding: BINDING;
  runInvocation: IWorkerInvocationRunner;
  encodeRpcOutcome: IWorkerRpcEncoder;
} & (
  | {
      repoType: 'AggregateAgentRepo' | 'ServiceAgentRepo';
      getAgentInstallation(
        key: KEY,
        system: IAgentWorkerConfig['system'],
      ): IExpectedAgentInstallation;
    }
  | ({
      managedRuntime: ManagedRuntime.ManagedRuntime<SERVICES, IAnyError>;
      repoType: Exclude<
        IRepoType,
        'SystemRepo' | 'AggregateAgentRepo' | 'ServiceAgentRepo'
      >;
    } & ({ system: ISystem } | { getSystemSpecHash: () => string }))
  | {
      managedRuntime: ManagedRuntime.ManagedRuntime<SERVICES, IAnyError>;
      repoType: 'SystemRepo';
      deferPreflight?: (
        workerEnv: Cloudflare.Env,
        storage: DurableObjectStorage,
      ) => boolean;
      preflight: (props: {
        key: KEY;
        db: IDb<CONFIG>;
        storage: DurableObjectStorage;
      }) => Effect.Effect<void, IAnyError, SERVICES>;
    }
  | {
      managedRuntime: ManagedRuntime.ManagedRuntime<SERVICES, IAnyError>;
      repoType?: undefined;
      system?: undefined;
    }
);

type ISchemaActivation<CONFIG extends IDbConfig> = {
  ctx: DurableObjectState;
  db: IDb<CONFIG>;
  dbConfig: CONFIG;
  isBootstrapped: boolean;
};

/** Own path identity, registration, bootstrap and activation for both schema lifecycles. */
export function makeDORepo<
  BASE extends IDORepoBase,
  KEY extends object,
  CONFIG extends IDbConfig,
  BINDING extends keyof Cloudflare.IDORepoNamespaces,
  SERVICES,
>(
  BaseClass: BASE,
  props: IDORepoProps<KEY, CONFIG, BINDING, SERVICES>,
  config: IDORepoConfig<KEY, CONFIG, SERVICES>,
  initializeSchema: (
    activation: ISchemaActivation<CONFIG>,
  ) => Effect.Effect<void, IAnyError>,
  preflightSchema: (
    activation: ISchemaActivation<CONFIG>,
  ) => Effect.Effect<boolean, IAnyError>,
): IDORepoClass<BASE, KEY, CONFIG, BINDING, SERVICES>;
export function makeDORepo<
  KEY extends object,
  CONFIG extends IDbConfig,
  BINDING extends keyof Cloudflare.IDORepoNamespaces,
  SERVICES,
>(
  BaseClass: IDORepoBase,
  props: IDORepoProps<KEY, CONFIG, BINDING, SERVICES>,
  config: IDORepoConfig<KEY, CONFIG, SERVICES>,
  initializeSchema: (
    activation: ISchemaActivation<CONFIG>,
  ) => Effect.Effect<void, IAnyError>,
  preflightSchema: (
    activation: ISchemaActivation<CONFIG>,
  ) => Effect.Effect<boolean, IAnyError>,
): unknown {
  const { namespaceBinding, runInvocation, encodeRpcOutcome, repoType } = props;
  const { bootstrap, dbConfig: dbConfigFn, nameUtils } = config;
  const preflight =
    props.repoType === 'SystemRepo' ? props.preflight : undefined;

  // Validate the physical identity before resolving the owner database.
  const initialize = Effect.fn('DORepo.initialize')(function* (input: {
    ctx: DurableObjectState;
    deferPreflight: boolean;
    boundConfig: IAgentWorkerConfig | undefined;
  }) {
    const { ctx, deferPreflight } = input;
    const name = ctx.id.name;
    invariant(name, 'DORepo must be accessed via getByName');

    const key = yield* nameUtils.parseName(name);
    if (repoType !== undefined && !env.ZEROSPIN_HOSTED_REGISTRATION) {
      yield* validateRepoSystemId({
        key,
        configuredSystemId: getInstanceSystemId(),
      });
    }
    const agentInstallation =
      'getAgentInstallation' in props
        ? props.getAgentInstallation(
            key,
            requireAgentWorkerConfig(input.boundConfig).system,
          )
        : undefined;
    const resolvedDbConfig = yield* dbConfigFn({ key });
    const db = makeDurableDb({
      storage: ctx.storage,
      dbConfig: resolvedDbConfig,
    });
    if (preflight !== undefined && !deferPreflight) {
      yield* preflight({ key, db, storage: ctx.storage });
    }

    return {
      agentInstallation,
      db,
      dbConfig: resolvedDbConfig,
      key,
      name,
      schema: resolvedDbConfig.schema,
    };
  });

  // Bind the owner surface to its selected base class and namespace.
  abstract class DORepo extends BaseClass {
    /** Resolve a stub lazily; activation and authorization belong to the receiver. */
    static readonly getRepo = bindRepoNamespace(nameUtils, namespaceBinding);

    // oxlint-disable-next-line no-undef -- Cloudflare supplies the ambient Rpc namespace; this declare field is erased.
    declare [Rpc.__DURABLE_OBJECT_BRAND]: never;
    declare protected readonly ctx: DurableObjectState;
    declare protected readonly env: Cloudflare.Env;

    readonly key: KEY;
    readonly name: string;
    readonly db: IDb<CONFIG>;
    readonly dbConfig: CONFIG;
    readonly schema: IDbConfigSchema<CONFIG>;
    readonly repoAlarms: IRepoAlarms<SERVICES>;
    readonly activate: () => Promise<void>;
    readonly [prepareRepoStartup]: () => Promise<void>;
    readonly [readCommittedStorage]: IDORepoInstance<
      KEY,
      CONFIG,
      SERVICES
    >[typeof readCommittedStorage];

    static get [agentWorkerConfig](): IAgentWorkerConfig | undefined {
      return undefined;
    }
    readonly [agentWorkerConfig]: IAgentWorkerConfig | undefined;
    readonly #runtime: ManagedRuntime.ManagedRuntime<SERVICES, IAnyError>;

    constructor(ctx: DurableObjectState, env: Cloudflare.Env) {
      super(ctx, env);
      this.repoAlarms = makeRepoAlarms<SERVICES>(ctx.storage, operation => {
        ctx.waitUntil(this.#runtime.runPromiseExit(runInvocation(operation)));
      });
      const boundConfig = new.target[agentWorkerConfig];
      this[agentWorkerConfig] = boundConfig;
      this.#runtime =
        'managedRuntime' in props
          ? props.managedRuntime
          : requireAgentWorkerConfig(boundConfig).managedRuntime;
      // Resolve the identity and owner database synchronously.
      const deferPreflight =
        props.repoType === 'SystemRepo' &&
        props.deferPreflight?.(env, ctx.storage) === true;
      const exit = runSynchronousExit(
        initialize({ ctx, deferPreflight, boundConfig }),
        this.#runtime.runSyncExit,
      );
      if (Exit.isFailure(exit)) {
        reportWorkerFailure({
          boundary: `${namespaceBinding}.initialize`,
          cause: exit.cause,
        });
      }
      const { agentInstallation, db, dbConfig, key, name, schema } =
        Effect.runSync(exit);
      this.key = key;
      this.name = name;
      this.db = db;
      this.dbConfig = dbConfig;
      this.schema = schema;

      // Both activation and a cold evaluation read must validate the physical
      // owner and its installed tables before registering the executable.
      const validateAndRegister = Effect.fn('DORepo.validateAndRegister')(
        function* () {
          // 1 — A hosted binding can resolve the System asynchronously. Check its
          // identity and any retained schema before registering a child.
          if (repoType !== undefined && env.ZEROSPIN_HOSTED_REGISTRATION) {
            yield* validateRepoSystemId({
              key,
              configuredSystemId: yield* Effect.promise(resolveReleaseSystemId),
            });
          }
          if (preflight !== undefined && deferPreflight) {
            yield* preflight({ key, db, storage: ctx.storage });
          }
          const isBootstrapped =
            ctx.storage.kv.get(IS_BOOTSTRAPPED_KV_KEY) === 'true';
          const storage = { ctx, db, dbConfig, isBootstrapped };
          const hasCurrentSchema = yield* preflightSchema(storage);

          // 2 — Registration checks the executable deployment or Agent
          // installation before initialization can change the child's storage.
          let removedAgentVersion: number | void = undefined;
          if (repoType !== undefined && repoType !== 'SystemRepo') {
            removedAgentVersion = yield* registerRepoWithSystem({
              name,
              schema,
              repoType,
              systemSpecHash: env.ZEROSPIN_HOSTED_REGISTRATION
                ? undefined
                : env.ZEROSPIN_HOSTED_DEPLOYMENT_KEY &&
                    (repoType === 'AggregateChain' ||
                      repoType === 'ServiceChain' ||
                      repoType === 'AggregateActorChain' ||
                      repoType === 'AggregateActorExposedArchive' ||
                      repoType === 'AggregateActorCommandArchive' ||
                      repoType === 'ServiceActorChain' ||
                      repoType === 'ServiceActorExposedArchive' ||
                      repoType === 'ServiceActorCommandArchive')
                  ? (yield* getSystemSpec()).hash
                  : 'getSystemSpecHash' in props
                    ? props.getSystemSpecHash()
                    : 'system' in props
                      ? getAuthoredSystemSpecHash(props.system)
                      : requireAgentWorkerConfig(boundConfig).systemSpecHash,
              ...(agentInstallation === undefined ? {} : { agentInstallation }),
            });
          }

          return { storage, hasCurrentSchema, removedAgentVersion };
        },
      )();

      /*
       * The Repo activation gate keeps requests out until the owner can safely
       * resume durable work. A deferred SystemRepo enters this gate on explicit
       * activation.
       *
       * 1. Validate identity and storage.
       * 2. Register the child with SystemRepo.
       * 3. Initialize tables and bootstrap once.
       * 4. Resume the owner and surface activation failures.
       */
      const start = async () => {
        // A base constructor runs before derived field initializers. Defer all
        // asynchronous startup so overrides may safely access those fields.
        await Promise.resolve();

        const startup = Effect.gen({ self: this }, function* () {
          const { storage, removedAgentVersion } = yield* validateAndRegister;

          // 3 — Confirm the bootstrap marker and its writes before calling owner
          // code that might fail and restart activation.
          ctx.storage.sql.exec('PRAGMA foreign_keys = ON;');

          yield* initializeSchema(storage);

          if (bootstrap !== null && !storage.isBootstrapped) {
            yield* bootstrap({ ctx, db, dbConfig, key, name, schema });
            ctx.storage.kv.put(IS_BOOTSTRAPPED_KV_KEY, 'true');
            yield* Effect.tryPromise({
              try: () => ctx.storage.sync(),
              catch: error =>
                ensureZerospinError({
                  code: 'migratable-do-repo-durability-failed',
                  message: 'Failed to confirm bootstrap writes',
                  error,
                }),
            });
          }

          // 4 — Pass through any removed Agent version so startup can reconcile
          // its installation. A hosted Agent awaiting deployment needs another
          // alarm.
          yield* this.onRepoStartup(removedAgentVersion ?? undefined);
        });
        await runStartup(startup);
      };
      const runStartup = async (
        startup: Effect.Effect<void, IAnyError | IZerospinErrorJson, SERVICES>,
      ) => {
        const exit = await this.#runtime.runPromiseExit(runInvocation(startup));
        if (Exit.isFailure(exit)) {
          // Workerd discards non-Error rejections as #<Object>, including
          // encoded failures propagated from another Repo during activation.
          const reason = exit.cause.reasons[0];
          if (
            exit.cause.reasons.length === 1 &&
            reason !== undefined &&
            Cause.isFailReason(reason)
          ) {
            const { code } = reason.error;
            if (code === 'agent-node-deployment-pending') {
              if (
                env.ZEROSPIN_HOSTED_REGISTRATION &&
                (repoType === 'AggregateAgentRepo' ||
                  repoType === 'ServiceAgentRepo')
              ) {
                await ctx.storage.setAlarm(Date.now() + 1000);
              }
              throw new Error(code);
            }
            // Startup rejects before awaitStartup can return an RPC envelope. Only
            // preserve a terminal signal for an authored, synchronous adapter failure.
            if (
              env.ZEROSPIN_HOSTED_REGISTRATION &&
              (repoType === 'AggregateVersionRepo' ||
                repoType === 'ServiceVersionRepo') &&
              (code === 'contract-payload-adapter-missing' ||
                code === 'contract-payload-adapter-failed' ||
                code === 'contract-payload-adapter-output-invalid' ||
                code === 'aggregate-predecessor-initialization-refused')
            ) {
              throw new Error('hosted-owner-adapter-refused');
            }
          }
          throw new Error(prettyUnknownFailure(exit.cause));
        }
      };

      // SystemRepo may open any child solely for a physical storage check.
      // Synchronous capability getters start preparation before returning a
      // subscriber; its next RPC waits for the same concurrency gate.
      let prepared: Promise<void> | undefined;
      let activation: Promise<void> | undefined;
      this[prepareRepoStartup] = () =>
        (prepared ??= ctx.blockConcurrencyWhile(start));
      // Explicit replay and committed evidence can use the prepared Repo while
      // normal startup waits for its independently captured finalized prefix.
      this.activate =
        repoType === 'AggregateVersionRepo' || repoType === 'ServiceVersionRepo'
          ? () =>
              (activation ??= this[prepareRepoStartup]()
                .then(() => runStartup(this[replayRepoStartup]()))
                .catch(error => {
                  activation = undefined;
                  throw error;
                }))
          : this[prepareRepoStartup];
      if (repoType === undefined) void this.activate();

      // A cold evaluation read needs the same owner and physical checks as
      // activation. It can use retained history when no local tables exist.
      this[readCommittedStorage] = Effect.fn('DORepo.readCommittedStorage')(
        function* () {
          const preparation = prepared;
          if (preparation !== undefined) {
            yield* Effect.promise(() => preparation);
            return db;
          }
          const { hasCurrentSchema } = yield* validateAndRegister;
          return hasCurrentSchema ? db : null;
        },
      )();
    }

    onRepoStartup(
      _removedAgentVersion?: number,
    ): Effect.Effect<void, IAnyError | IZerospinErrorJson, SERVICES> {
      return Effect.void;
    }

    [replayRepoStartup](): Effect.Effect<
      void,
      IAnyError | IZerospinErrorJson,
      SERVICES
    > {
      return Effect.void;
    }

    async onAlarm(): Promise<void> {
      await this[prepareRepoStartup]();
      return this.#runtime.runPromise(runInvocation(this.repoAlarms.run()));
    }

    /** Preserve superclass initialization before its native-compatible alarm hook. */
    override async alarm(): Promise<void> {
      await this[prepareRepoStartup]();
      const inheritedAlarm = BaseClass.prototype.alarm;
      if (inheritedAlarm !== undefined) {
        await inheritedAlarm.call(this);
        return;
      }
      await this.onAlarm();
    }

    preflightStorage() {
      return this.#runtime.runPromise(
        preflightSchema({
          ctx: this.ctx,
          db: this.db,
          dbConfig: this.dbConfig,
          isBootstrapped:
            this.ctx.storage.kv.get(IS_BOOTSTRAPPED_KV_KEY) === 'true',
        }).pipe(Effect.asVoid, encodeRpcOutcome),
      );
    }

    async awaitStartup() {
      await this.activate();
      return this.#runtime.runPromise(encodeRpcOutcome(awaitStartup()));
    }

    async getRepoTableRows({ tableName }: { tableName: string }) {
      // Encode table inspection at the RPC boundary.
      return this.#runtime.runPromise(
        getRepoTableRows({
          activate: this.activate,
          db: this.db,
          schema: this.schema,
          tableName,
        }).pipe(encodeRpcOutcome),
      );
    }
  }
  return DORepo;
}
