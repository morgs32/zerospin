import { VersionSchema } from '@zerospin/core/declaration/VersionSchema';
import type { IDb } from '@zerospin/core/drizzle/types';
import { readRpcEnvelope } from '@zerospin/core/utils/readRpcEnvelope';
import {
  makeZerospinError,
  mapParseError,
  type IZerospinError,
  type IZerospinErrorJson,
} from '@zerospin/error';
import type { IRpcEnvelope } from '@zerospin/logger';
import { DurableObject, RpcTarget } from 'cloudflare:workers';
import { asc, desc, eq, gt, lte } from 'drizzle-orm';
import * as Effect from 'effect/Effect';
import * as Schema from 'effect/Schema';
import * as Semaphore from 'effect/Semaphore';
import { isEqual } from 'es-toolkit';

import {
  enrollAgentFromImportedCheckpoint,
  retireAgentSubscription,
  ServiceAgentProjectionKeySchema,
  type AgentSubscription,
  type ImportedAgentEnrollment,
} from '../agentSubscriptions/agentSubscriptions.js';
import { bindRepoNamespace } from '../makeDORepo/bindRepoNamespace.js';
import {
  makeArchiveFanoutQueue,
  makeFanoutQueue,
  type IFanoutDelivery,
  type IFanoutDeliveryQueue,
  type IFanoutQueue,
} from '../makeFanoutQueue/makeFanoutQueue.js';
import { makeMigratableDORepo } from '../makeMigratableDORepo/makeMigratableDORepo.js';
import { makeMigratableDORepoConfig } from '../makeMigratableDORepo/makeMigratableDORepoConfig.js';
import { makeRecoveryRegistry } from '../makeRecoveryRegistry/makeRecoveryRegistry.js';
import {
  getLocalServiceActorVersionRepo,
  getLocalServiceVersionArchive,
} from '../ownerOperations/releaseRepoNamespaces.js';
import {
  decodeProjection,
  encodeProjection,
  ProjectionValues,
} from '../projection/actorProjection.js';
import { enrollActorFromImportedCheckpoint } from '../resourceBranch/enrollActorFromImportedCheckpoint/enrollActorFromImportedCheckpoint.js';
import type { ImportedActorEnrollment } from '../resourceBranch/ImportedActorEnrollment.js';
import {
  makeWorkerRpcEnvelope,
  runWorkerInvocation,
} from '../runWorkerInvocation/runWorkerInvocation.js';
import type { IServiceProjectionKey } from '../ServiceActorVersionChain/serviceActorVersionChainName.js';
import { serviceChainNameUtils } from '../ServiceChain/serviceChainName.js';
import { genesisDispositionChainHash } from '../serviceDispositionChainHash/serviceDispositionChainHash.js';
import {
  authoredReleaseRepoRuntime,
  requireAuthoredWorkerConfig,
} from '../workerConfiguration/workerConfiguration.js';

import { adoptBranchCheckpoint } from './adoptBranchCheckpoint.js';
import { appendEvaluatedCommandsTx } from './appendEvaluatedCommandsTx.js';
import {
  EvaluatedServiceCommandSchema,
  type IEvaluatedServiceCommand,
  type IServiceCommandCheckpoint,
} from './evaluatedServiceCommand.js';
import { readServiceCommandPage } from './readServiceCommandPage.js';
import { serviceVersionChainDbConfig } from './serviceVersionChainDbConfig.js';
import { serviceVersionChainName } from './serviceVersionChainName.js';
import '../SystemRepo/registerRepo/systemRepoNamespaces.js';

const getServiceChain = bindRepoNamespace(
  serviceChainNameUtils,
  'SERVICE_CHAIN',
);

const migratableDORepoConfig = makeMigratableDORepoConfig({
  migrations: [],
  ...serviceVersionChainName,
  dbConfig: serviceVersionChainDbConfig,
});
type IServiceHistoryPage = {
  rows: readonly IEvaluatedServiceCommand[];
  lastIndex: number;
};
type IServiceHistoryError = IZerospinError | IZerospinErrorJson;
const readTip = (db: IDb) =>
  db
    .select({
      index: serviceVersionChainDbConfig.schema.historyHead.serviceIndex,
    })
    .from(serviceVersionChainDbConfig.schema.historyHead)
    .where(eq(serviceVersionChainDbConfig.schema.historyHead.singletonId, 1))
    .get()?.index ?? 0;

/** Immutable release command output and projection delivery from retained commands. */
export class ServiceVersionChain extends makeMigratableDORepo(
  DurableObject<Cloudflare.Env>,
  {
    repoType: 'ServiceVersionChain',
    getSystemSpecHash: authoredReleaseRepoRuntime.getSystemSpecHash,
    get managedRuntime() {
      return authoredReleaseRepoRuntime.managedRuntime;
    },
    runInvocation: runWorkerInvocation,
    encodeRpcOutcome: makeWorkerRpcEnvelope,
    namespaceBinding: 'SERVICE_VERSION_CHAIN',
    migratableDORepoConfig,
  },
) {
  readonly recoveryRegistry = makeRecoveryRegistry(this.repoAlarms);

  #resolveFanoutActor(actorName: string) {
    return Effect.gen({ self: this }, function* () {
      const serviceRelease =
        requireAuthoredWorkerConfig().system.services[this.key.serviceName]
          ?.releases[this.key.serviceVersion];
      if (serviceRelease === undefined) {
        return yield* makeZerospinError('service-version-unsupported');
      }
      const actor = serviceRelease.actors[actorName];
      if (!actor?.session) {
        return yield* makeZerospinError({
          code: 'actor-version-unsupported',
          message: `Unsupported actor ${actorName} in ${this.key.serviceName}@${this.key.serviceVersion}`,
        });
      }
      return actor;
    });
  }

  readonly #actorVersionRepoFanout: IFanoutQueue<
    'actorVersionRepoFanout',
    IServiceProjectionKey,
    IEvaluatedServiceCommand,
    IServiceHistoryError
  > = makeFanoutQueue({
    RpcTarget,
    managedRuntime: authoredReleaseRepoRuntime.managedRuntime,
    runInvocation: runWorkerInvocation,
    background: promise => this.ctx.waitUntil(promise),
    encodeRpcOutcome: makeWorkerRpcEnvelope,
    concurrency: 100,
    name: 'actorVersionRepoFanout',
    db: this.db,
    key: this.key,
    recoveryRegistry: this.recoveryRegistry,
    subscriberTable: this.schema.actorVersionRepoFanoutSubscribers,
    subscriberIdentityColumns: {
      actorName: this.schema.actorVersionRepoFanoutSubscribers.actorName,
      projectionKey:
        this.schema.actorVersionRepoFanoutSubscribers.projectionKey,
    },
    subscriberIndexColumn:
      this.schema.actorVersionRepoFanoutSubscribers.acknowledgedServiceIndex,
    subscriberIdentityFromKey: ({ actorName, actorVersion, projection }) =>
      Effect.gen({ self: this }, function* () {
        const actor = yield* this.#resolveFanoutActor(actorName);
        if (actor.version !== actorVersion) {
          return yield* makeZerospinError({
            code: 'actor-version-unsupported',
            message: `Unsupported actor ${actorName}@${actorVersion} in ${this.key.serviceName}@${this.key.serviceVersion}`,
          });
        }
        const projectionKey = yield* encodeProjection({
          actor,
          projection,
        }).pipe(
          Effect.mapError(() => makeZerospinError('repo-key-encode-failed')),
        );
        return { actorName, projectionKey };
      }),
    subscriberKeyFromIdentity: ({ actorName, projectionKey }) =>
      Effect.gen({ self: this }, function* () {
        const actor = yield* this.#resolveFanoutActor(actorName);
        const projection = yield* decodeProjection(projectionKey);
        return {
          ...this.key,
          actorName,
          actorVersion: actor.version,
          projection,
        };
      }),
    subscriberKeySchema: Schema.Struct({
      systemId: Schema.String,
      serviceName: Schema.String,
      serviceVersion: VersionSchema,
      actorName: Schema.String,
      actorVersion: VersionSchema,
      projection: ProjectionValues,
    }),
    readTip: () => readTip(this.db),
    readPage: page => this.#readPage(page),
    openReceiver: (key, source) =>
      getLocalServiceActorVersionRepo({ key }).pipe(
        Effect.flatMap(repo =>
          Effect.promise(() => repo.actorVersionRepoFanoutSubscriber(source)),
        ),
      ),
  });

  /** First enrollment starts at the imported materialization, even ahead of publication. */
  async enrollActorFromImportedCheckpoint(
    props: typeof ImportedActorEnrollment.Type,
  ) {
    await this.activate();
    return authoredReleaseRepoRuntime.managedRuntime.runPromise(
      enrollActorFromImportedCheckpoint({
        enrollment: props,
        resolveActor: actorName => this.#resolveFanoutActor(actorName),
        commitWithRecovery: this.repoAlarms.commitWithRecovery,
        insertSubscriber: (
          actorName,
          projectionKey,
          acknowledgedServiceIndex,
        ) =>
          this.db
            .insert(this.schema.actorVersionRepoFanoutSubscribers)
            .values({ actorName, projectionKey, acknowledgedServiceIndex })
            .onConflictDoNothing()
            .run(),
      }).pipe(effect => makeWorkerRpcEnvelope(effect)),
    );
  }

  get actorVersionRepoFanout(): IFanoutQueue<
    'actorVersionRepoFanout',
    IServiceProjectionKey,
    IEvaluatedServiceCommand,
    IServiceHistoryError
  > {
    void this.activate();
    return this.#actorVersionRepoFanout;
  }

  constructor(ctx: DurableObjectState, env: Cloudflare.Env) {
    super(ctx, env);
    makeFanoutQueue({
      RpcTarget,
      managedRuntime: authoredReleaseRepoRuntime.managedRuntime,
      runInvocation: runWorkerInvocation,
      background: promise => this.ctx.waitUntil(promise),
      encodeRpcOutcome: makeWorkerRpcEnvelope,
      concurrency: 100,
      name: 'agentVersionRepoFanout',
      db: this.db,
      key: this.key,
      recoveryRegistry: this.recoveryRegistry,
      subscriberTable: this.schema.agentVersionRepoFanoutSubscribers,
      subscriberIdentityColumns: {
        agentName: this.schema.agentVersionRepoFanoutSubscribers.agentName,
        agentVersion:
          this.schema.agentVersionRepoFanoutSubscribers.agentVersion,
      },
      subscriberIndexColumn:
        this.schema.agentVersionRepoFanoutSubscribers.acknowledgedServiceIndex,
      subscriberIdentityFromKey: ({
        agentName,
        agentVersion,
      }: typeof ServiceAgentProjectionKeySchema.Type) =>
        Effect.succeed({ agentName, agentVersion }),
      subscriberKeyFromIdentity: identity =>
        Effect.succeed({ ...this.key, ...identity }),
      subscriberKeySchema: ServiceAgentProjectionKeySchema,
      readTip: () => readTip(this.db),
      readPage: page => this.#readPage(page),
      openReceiver: ({ agentName, agentVersion }) =>
        Effect.succeed({
          receive: (page: IFanoutDelivery<IEvaluatedServiceCommand>) =>
            this.env.INSTANCE_ROUTER.deliverServiceAgentProjection(
              { agentName, agentVersion },
              page,
            ),
        }),
    });
  }

  async retireAgentSubscription(agent: typeof AgentSubscription.Type) {
    await this.activate();
    return authoredReleaseRepoRuntime.managedRuntime.runPromise(
      retireAgentSubscription(
        this.db,
        this.schema.retiredAgentSubscriptions,
        this.schema.agentVersionRepoFanoutSubscribers,
        agent,
        this.repoAlarms.commitWithRecovery,
      ).pipe(effect => makeWorkerRpcEnvelope(effect)),
    );
  }

  async enrollAgentFromImportedCheckpoint(
    enrollment: typeof ImportedAgentEnrollment.Type,
  ) {
    await this.activate();
    return authoredReleaseRepoRuntime.managedRuntime.runPromise(
      enrollAgentFromImportedCheckpoint({
        db: this.db,
        retirements: this.schema.retiredAgentSubscriptions,
        commitWithRecovery: this.repoAlarms.commitWithRecovery,
        enrollment,
        insert: (tx, agent, acknowledgedServiceIndex) =>
          tx
            .insert(this.schema.agentVersionRepoFanoutSubscribers)
            .values({ ...agent, acknowledgedServiceIndex })
            .onConflictDoNothing()
            .run(),
      }).pipe(effect => makeWorkerRpcEnvelope(effect)),
    );
  }

  readonly #appendSemaphore = Semaphore.makeUnsafe(1);

  readonly #archiveFanout: IFanoutDeliveryQueue<
    'archiveFanout',
    IEvaluatedServiceCommand,
    IServiceHistoryError
  > = makeArchiveFanoutQueue({
    RpcTarget,
    managedRuntime: authoredReleaseRepoRuntime.managedRuntime,
    runInvocation: runWorkerInvocation,
    encodeRpcOutcome: makeWorkerRpcEnvelope,
    background: promise => this.ctx.waitUntil(promise),
    db: this.db,
    recoveryRegistry: this.recoveryRegistry,
    subscriberTable: this.schema.archiveFanoutSubscribers,
    subscriberIdentityColumns: {
      singletonId: this.schema.archiveFanoutSubscribers.singletonId,
    },
    subscriberIndexColumn:
      this.schema.archiveFanoutSubscribers.acknowledgedServiceIndex,
    readTip: () => readTip(this.db),
    readPage: page => {
      const lastIndex = readTip(this.db);
      if (page.afterIndex >= Math.min(page.maxIndex ?? lastIndex, lastIndex)) {
        return Effect.succeed({ rows: [], lastIndex });
      }
      const range = this.#archiveRange(page.afterIndex + 1);
      return this.#readPage({
        ...page,
        maxIndex: Math.min(page.maxIndex ?? lastIndex, range.lastServiceIndex),
      });
    },
    acknowledge: (tx, _identity, throughIndex) => {
      tx.delete(this.schema.commands)
        .where(lte(this.schema.commands.serviceIndex, throughIndex))
        .run();
    },
    openReceiver: () =>
      Effect.succeed({
        receive: (delivery: IFanoutDelivery<IEvaluatedServiceCommand>) =>
          authoredReleaseRepoRuntime.managedRuntime.runPromise(
            this.#deliverArchivePage(delivery.rows).pipe(effect =>
              makeWorkerRpcEnvelope(effect),
            ),
          ),
        [Symbol.dispose]: () => {},
      }),
  });

  get archiveFanout() {
    void this.activate();
    return this.#archiveFanout;
  }

  override onRepoStartup() {
    return Effect.sync(() => {
      this.db.transaction(tx => {
        tx.insert(this.schema.historyHead)
          .values({
            singletonId: 1,
            serviceIndex: 0,
            commandId: null,
            dispositionChainHash: genesisDispositionChainHash(),
          })
          .onConflictDoNothing()
          .run();
        const release =
          requireAuthoredWorkerConfig().system.services[this.key.serviceName]
            ?.releases[this.key.serviceVersion];
        if (release?.branchFrom === undefined) {
          tx.insert(this.schema.archives)
            .values({ firstServiceIndex: 1 })
            .onConflictDoNothing()
            .run();
        }
        tx.insert(this.schema.archiveFanoutSubscribers)
          .values({ singletonId: 1, acknowledgedServiceIndex: 0 })
          .onConflictDoNothing()
          .run();
      });
    });
  }

  #archivedThrough() {
    return (
      this.db
        .select()
        .from(this.schema.archiveFanoutSubscribers)
        .where(eq(this.schema.archiveFanoutSubscribers.singletonId, 1))
        .get()?.acknowledgedServiceIndex ?? 0
    );
  }

  #archiveRange(serviceIndex: number) {
    const archive = this.db
      .select()
      .from(this.schema.archives)
      .where(lte(this.schema.archives.firstServiceIndex, serviceIndex))
      .orderBy(desc(this.schema.archives.firstServiceIndex))
      .limit(1)
      .get();
    if (archive === undefined) {
      throw makeZerospinError('service-version-archive-directory-missing');
    }
    const next = this.db
      .select()
      .from(this.schema.archives)
      .where(
        gt(this.schema.archives.firstServiceIndex, archive.firstServiceIndex),
      )
      .orderBy(asc(this.schema.archives.firstServiceIndex))
      .limit(1)
      .get();
    return {
      firstServiceIndex: archive.firstServiceIndex,
      lastServiceIndex:
        next === undefined
          ? Number.MAX_SAFE_INTEGER
          : next.firstServiceIndex - 1,
    };
  }

  /*
   * ServiceVersionChain writes an Archive page on behalf of archiveFanout.
   * Only the queue acknowledgement can prune the local copies.
   *
   * 1. Select the range for the next position.
   * 2. Handle a definite capacity refusal.
   * 3. Advance only after a successful write.
   */
  #deliverArchivePage(
    rows: readonly IEvaluatedServiceCommand[],
  ): Effect.Effect<void, IServiceHistoryError> {
    return Effect.gen({ self: this }, function* () {
      let offset = 0;
      while (offset < rows.length) {
        // 1 — A previous attempt may already have committed a successor route.
        // Split at that boundary before sending the next batch.
        const first = rows[offset]!;
        const range = this.#archiveRange(first.serviceIndex);
        const chunk = rows
          .slice(offset)
          .filter(command => command.serviceIndex <= range.lastServiceIndex);
        const archive = yield* getLocalServiceVersionArchive({
          key: { ...this.key, firstServiceIndex: range.firstServiceIndex },
        });
        const reply = yield* Effect.promise(() =>
          archive.appendEvaluatedCommands({ commands: chunk }),
        );
        const result = yield* readRpcEnvelope(reply).pipe(
          Effect.match({
            onSuccess: () => ({ _tag: 'Success' as const }),
            onFailure: error => ({ _tag: 'Failure' as const, error }),
          }),
        );

        // 2 — Only a valid full-Archive reply identifies a safe split. Persist
        // the new route and retry the same offset in case the page spans it.
        if (
          result._tag === 'Failure' &&
          result.error.code === 'service-version-archive-full'
        ) {
          const error = result.error;
          const { lastServiceIndex } = yield* Schema.decodeUnknownEffect(
            Schema.Struct({
              lastServiceIndex: Schema.Number.check(
                Schema.isInt(),
                Schema.isGreaterThanOrEqualTo(0),
              ),
            }),
          )(error.extra).pipe(
            mapParseError({
              code: 'service-version-archive-head-invalid',
              prefix: 'Invalid full Archive head',
            }),
          );
          if (
            lastServiceIndex < range.firstServiceIndex ||
            lastServiceIndex >= range.lastServiceIndex
          ) {
            return yield* Effect.fail(error);
          }
          this.db.transaction(tx => {
            tx.insert(this.schema.archives)
              .values({ firstServiceIndex: lastServiceIndex + 1 })
              .onConflictDoNothing()
              .run();
          });
          continue;
        }

        // 3 — An uncertain reply leaves this batch eligible for exact redelivery.
        // A new route here could give one position two physical owners.
        if (result._tag === 'Failure') return yield* Effect.fail(result.error);
        offset += chunk.length;
      }
    });
  }

  #readPredecessorPage(
    afterIndex: number,
    maxIndex: number,
  ): Effect.Effect<IServiceHistoryPage, IServiceHistoryError> {
    return Effect.gen({ self: this }, function* () {
      const issuer = this.env.ZEROSPIN_HOSTED_RELEASE_RPC;
      if (issuer !== undefined) {
        return yield* Effect.promise(async () => {
          using rpc = await issuer.getReleaseRpc();
          return await rpc.readPredecessorHistoryPage(afterIndex, maxIndex);
        }).pipe(
          Effect.flatMap(
            readRpcEnvelope<IServiceHistoryPage, IZerospinErrorJson>,
          ),
        );
      }
      const chain = yield* getServiceChain({ key: this.key });
      return yield* Effect.promise(() =>
        chain.readPredecessorHistoryPage({
          serviceVersion: this.key.serviceVersion,
          afterIndex,
          maxIndex,
        }),
      ).pipe(Effect.flatMap(readRpcEnvelope));
    });
  }

  /** Adopt the materialized prefix only when its immutable published checkpoint is readable. */
  async initializeBranchHistory(props: {
    caughtUpThrough: number;
    dispositionChainHash: string;
  }): Promise<IRpcEnvelope<void, IZerospinErrorJson>> {
    return authoredReleaseRepoRuntime.managedRuntime.runPromise(
      Effect.gen({ self: this }, function* () {
        const { caughtUpThrough, dispositionChainHash } =
          yield* Schema.decodeUnknownEffect(
            Schema.Struct({
              caughtUpThrough: Schema.Number.check(
                Schema.isInt(),
                Schema.isGreaterThanOrEqualTo(0),
              ),
              dispositionChainHash: Schema.String.check(
                Schema.isPattern(/^[a-f0-9]{64}$/u),
              ),
            }),
          )(props, { onExcessProperty: 'error' }).pipe(
            mapParseError({
              code: 'service-branch-checkpoint-invalid',
              prefix: 'Invalid Service branch checkpoint',
            }),
          );
        const predecessorVersion =
          requireAuthoredWorkerConfig().system.services[this.key.serviceName]
            ?.releases[this.key.serviceVersion]?.branchFrom?.version;
        if (
          predecessorVersion === undefined ||
          predecessorVersion >= this.key.serviceVersion
        ) {
          return yield* makeZerospinError('service-branch-predecessor-invalid');
        }
        yield* Effect.promise(this.activate);
        const stored = this.db.select().from(this.schema.branchPoint).get();
        if (stored !== undefined) {
          if (
            stored.predecessorVersion !== predecessorVersion ||
            stored.caughtUpThrough !== caughtUpThrough ||
            stored.dispositionChainHash !== dispositionChainHash
          ) {
            return yield* makeZerospinError(
              'service-branch-checkpoint-mismatch',
            );
          }
          return;
        }
        if (readTip(this.db) !== 0) {
          return yield* makeZerospinError('service-branch-checkpoint-mismatch');
        }
        let commandId: string | null = null;
        let expectedHash = genesisDispositionChainHash();
        if (caughtUpThrough > 0) {
          const page = yield* this.#readPredecessorPage(
            caughtUpThrough - 1,
            caughtUpThrough,
          );
          const command = page.rows[0];
          if (command?.serviceIndex !== caughtUpThrough) {
            return yield* makeZerospinError({
              code: 'service-predecessor-history-missing',
              extra: { retryable: true },
            });
          }
          expectedHash = command.dispositionChainHash;
          commandId = command.id;
        }
        if (dispositionChainHash !== expectedHash) {
          return yield* makeZerospinError('service-branch-checkpoint-mismatch');
        }
        yield* Effect.sync(() =>
          adoptBranchCheckpoint(this.db, {
            predecessorVersion,
            caughtUpThrough,
            dispositionChainHash,
            commandId,
          }),
        ).pipe(this.repoAlarms.commitWithRecovery);
      }).pipe(this.#appendSemaphore.withPermits(1), effect =>
        makeWorkerRpcEnvelope(effect),
      ),
    );
  }

  #readEvaluatedCommand(serviceIndex: number) {
    return this.#readPage({
      afterIndex: serviceIndex - 1,
      maxIndex: serviceIndex,
    }).pipe(Effect.map(page => page.rows[0]?.row ?? null));
  }

  #readPage(page: { afterIndex: number; maxIndex?: number }): Effect.Effect<
    {
      rows: readonly { row: IEvaluatedServiceCommand; index: number }[];
      lastIndex: number;
    },
    IServiceHistoryError
  > {
    return Effect.gen({ self: this }, function* () {
      const lastIndex = readTip(this.db);
      const maxIndex = Math.min(lastIndex, page.maxIndex ?? lastIndex);
      if (page.afterIndex >= maxIndex) return { rows: [], lastIndex };
      const branch = this.db.select().from(this.schema.branchPoint).get();
      if (branch && page.afterIndex < branch.caughtUpThrough) {
        const { rows } = yield* this.#readPredecessorPage(
          page.afterIndex,
          Math.min(maxIndex, branch.caughtUpThrough),
        );
        if (rows[0]?.serviceIndex !== page.afterIndex + 1) {
          return yield* makeZerospinError(
            'service-predecessor-history-missing',
          );
        }
        return {
          rows: rows.map(row => ({ row, index: row.serviceIndex })),
          lastIndex,
        };
      }
      const archivedThrough = this.#archivedThrough();
      if (page.afterIndex < archivedThrough) {
        const range = this.#archiveRange(page.afterIndex + 1);
        const archive = yield* getLocalServiceVersionArchive({
          key: { ...this.key, firstServiceIndex: range.firstServiceIndex },
        });
        const archived = yield* Effect.promise(() =>
          archive.getPage({
            afterIndex: page.afterIndex,
            maxIndex: Math.min(
              maxIndex,
              archivedThrough,
              range.lastServiceIndex,
            ),
          }),
        ).pipe(Effect.flatMap(readRpcEnvelope));
        if (archived.rows[0]?.serviceIndex !== page.afterIndex + 1) {
          return yield* makeZerospinError(
            'service-version-archive-history-missing',
          );
        }
        return {
          rows: archived.rows.map(row => ({ row, index: row.serviceIndex })),
          lastIndex,
        };
      }
      const rows = readServiceCommandPage({
        db: this.db,
        dbConfig: serviceVersionChainDbConfig,
        afterIndex: page.afterIndex,
        maxIndex,
      });
      if (rows[0]?.index !== page.afterIndex + 1) {
        return yield* makeZerospinError(
          'service-version-archive-history-missing',
        );
      }
      return { rows, lastIndex };
    });
  }

  /*
   * ServiceVersionChain publishes a bounded local suffix. Actor, Agent and
   * Archive delivery each advance independently from this history.
   *
   * 1. Validate the publication request.
   * 2. Compare retries with immutable history.
   * 3. Commit fresh rows with the logical head.
   */
  async appendEvaluatedCommands(props: {
    commands: readonly IEvaluatedServiceCommand[];
  }): Promise<IRpcEnvelope<void, IZerospinErrorJson>> {
    return authoredReleaseRepoRuntime.managedRuntime.runPromise(
      Effect.gen({ self: this }, function* () {
        // 1 — Check owner and order before contending for the append permit.
        const { commands } = yield* Schema.decodeUnknownEffect(
          Schema.Struct({
            commands: Schema.Array(
              Schema.toType(EvaluatedServiceCommandSchema),
            ),
          }),
        )(props, { onExcessProperty: 'error' }).pipe(
          mapParseError({
            code: 'service-evaluated-command-invalid',
            prefix: 'Invalid evaluated command',
          }),
        );
        if (
          commands.some(command => command.serviceName !== this.key.serviceName)
        ) {
          return yield* makeZerospinError(
            'service-evaluated-command-owner-mismatch',
          );
        }
        for (let index = 1; index < commands.length; index += 1) {
          if (
            commands[index]!.serviceIndex <= commands[index - 1]!.serviceIndex
          ) {
            return yield* makeZerospinError(
              'service-evaluated-command-order-invalid',
            );
          }
        }
        yield* Effect.promise(this.activate);
        yield* Effect.gen({ self: this }, function* () {
          const serviceRelease =
            requireAuthoredWorkerConfig().system.services[this.key.serviceName]
              ?.releases[this.key.serviceVersion];
          if (
            serviceRelease?.branchFrom &&
            !this.db.select().from(this.schema.branchPoint).get()
          ) {
            return yield* makeZerospinError({
              code: 'service-branch-history-uninitialized',
              extra: { retryable: true },
            });
          }

          // 2 — The Archive may already own an acknowledged row. Read through
          // the directory before deciding which positions are new.
          const tip = readTip(this.db);
          for (const command of commands) {
            if (command.serviceIndex > tip) break;
            const retained = yield* this.#readEvaluatedCommand(
              command.serviceIndex,
            );
            if (!isEqual(retained, command)) {
              return yield* makeZerospinError(
                'service-evaluated-command-mismatch',
              );
            }
          }

          // 3 — The transaction checks Archive capacity and keeps the full output
          // readable until archiveFanout acknowledges its own copy.
          yield* appendEvaluatedCommandsTx(this.db, {
            commands: commands.filter(command => command.serviceIndex > tip),
            serviceRelease,
          }).pipe(this.repoAlarms.commitWithRecovery);
        }).pipe(this.#appendSemaphore.withPermits(1));
      }).pipe(effect => makeWorkerRpcEnvelope(effect)),
    );
  }

  /** Read retained evaluated history without publication, execution, or source callbacks. */
  async getEvaluatedCommandPage(props: {
    afterIndex: number;
    maxIndex?: number;
  }): Promise<IRpcEnvelope<IServiceHistoryPage, IZerospinErrorJson>> {
    return authoredReleaseRepoRuntime.managedRuntime.runPromise(
      Effect.gen({ self: this }, function* () {
        const page = yield* Schema.decodeUnknownEffect(
          Schema.Struct({
            afterIndex: Schema.Number.check(
              Schema.isInt(),
              Schema.isGreaterThanOrEqualTo(0),
              Schema.isLessThanOrEqualTo(Number.MAX_SAFE_INTEGER),
            ),
            maxIndex: Schema.optionalKey(
              Schema.Number.check(
                Schema.isInt(),
                Schema.isGreaterThanOrEqualTo(0),
                Schema.isLessThanOrEqualTo(Number.MAX_SAFE_INTEGER),
              ),
            ),
          }),
        )(props, { onExcessProperty: 'error' }).pipe(
          mapParseError({
            code: 'service-history-page-invalid',
            prefix: 'Invalid Service history page',
          }),
        );
        yield* Effect.promise(this.activate);
        const result = yield* this.#readPage(page);
        return {
          rows: result.rows.map(entry => entry.row),
          lastIndex: result.lastIndex,
        };
      }).pipe(effect => makeWorkerRpcEnvelope(effect)),
    );
  }

  async getEvaluatedCommand(props: {
    serviceIndex: number;
  }): Promise<
    IRpcEnvelope<IEvaluatedServiceCommand | null, IZerospinErrorJson>
  > {
    return authoredReleaseRepoRuntime.managedRuntime.runPromise(
      Effect.gen({ self: this }, function* () {
        const { serviceIndex } = yield* Schema.decodeUnknownEffect(
          Schema.Struct({
            serviceIndex: Schema.Number.check(
              Schema.isInt(),
              Schema.isGreaterThan(0),
            ),
          }),
        )(props).pipe(
          mapParseError({
            code: 'service-result-cursor-invalid',
            prefix: 'Invalid result cursor',
          }),
        );
        yield* Effect.promise(this.activate);
        return yield* this.#readEvaluatedCommand(serviceIndex);
      }).pipe(effect => makeWorkerRpcEnvelope(effect)),
    );
  }

  async getInputCheckpoint(
    props: { serviceIndex?: number } = {},
  ): Promise<
    IRpcEnvelope<IServiceCommandCheckpoint | null, IZerospinErrorJson>
  > {
    return authoredReleaseRepoRuntime.managedRuntime.runPromise(
      Effect.gen({ self: this }, function* () {
        const { serviceIndex } = yield* Schema.decodeUnknownEffect(
          Schema.Struct({
            serviceIndex: Schema.optional(
              Schema.Number.check(
                Schema.isInt(),
                Schema.isGreaterThanOrEqualTo(0),
              ),
            ),
          }),
        )(props).pipe(
          mapParseError({
            code: 'service-result-cursor-invalid',
            prefix: 'Invalid checkpoint cursor',
          }),
        );
        yield* Effect.promise(this.activate);
        const index = serviceIndex ?? readTip(this.db);
        if (index === 0) {
          return {
            serviceIndex: 0,
            id: null,
            dispositionChainHash: genesisDispositionChainHash(),
          };
        }
        const row = yield* this.#readEvaluatedCommand(index);
        if (row === null) return null;
        return {
          serviceIndex: row.serviceIndex,
          id: row.id,
          dispositionChainHash: row.dispositionChainHash,
        };
      }).pipe(effect => makeWorkerRpcEnvelope(effect)),
    );
  }
}
