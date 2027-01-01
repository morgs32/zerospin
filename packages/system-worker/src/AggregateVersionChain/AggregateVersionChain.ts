import { readRpcEnvelope } from '@zerospin/core/utils/readRpcEnvelope';
import {
  makeZerospinError,
  mapParseError,
  prettyUnknownFailure,
  type IZerospinError,
  type IZerospinErrorJson,
} from '@zerospin/error';
import type { IRpcEnvelope } from '@zerospin/logger';
import { DurableObject, RpcTarget } from 'cloudflare:workers';
import { and, desc, eq, lte } from 'drizzle-orm';
import * as Effect from 'effect/Effect';
import * as Schema from 'effect/Schema';
import * as Semaphore from 'effect/Semaphore';
import { isEqual } from 'es-toolkit';

import {
  AggregateAgentProjectionKeySchema,
  enrollAgentFromImportedCheckpoint,
  retireAgentSubscription,
  type AgentSubscription,
  type ImportedAgentEnrollment,
} from '../agentSubscriptions/agentSubscriptions.js';
import {
  AggregateActorVersionKeySchema,
  type IAggregateActorVersionKey,
} from '../AggregateActorExposedArchive/aggregateActorArchive.js';
import { genesisDispositionChainHash } from '../aggregateDispositionChainHash/aggregateDispositionChainHash.js';
import {
  makeFanoutQueue,
  type IFanoutDelivery,
  type IFanoutQueue,
} from '../makeFanoutQueue/makeFanoutQueue.js';
import { makeMigratableDORepo } from '../makeMigratableDORepo/makeMigratableDORepo.js';
import { makeMigratableDORepoConfig } from '../makeMigratableDORepo/makeMigratableDORepoConfig.js';
import { makeRecoveryRegistry } from '../makeRecoveryRegistry/makeRecoveryRegistry.js';
import {
  getLocalAggregateActorVersionRepo,
  getLocalAggregateVersionArchive,
} from '../ownerOperations/releaseRepoNamespaces.js';
import {
  decodeSubscriberIdentity,
  encodeSubscriberIdentity,
} from '../projection/actorProjection.js';
import { enrollActorFromImportedCheckpoint } from '../resourceBranch/enrollActorFromImportedCheckpoint/enrollActorFromImportedCheckpoint.js';
import type { ImportedActorEnrollment } from '../resourceBranch/ImportedActorEnrollment.js';
import type { IResourceBranchCheckpoint } from '../resourceBranch/resourceBranch.js';
import {
  makeWorkerRpcEnvelope,
  runWorkerInvocation,
} from '../runWorkerInvocation/runWorkerInvocation.js';
import {
  authoredReleaseRepoRuntime,
  requireAuthoredWorkerConfig,
} from '../workerConfiguration/workerConfiguration.js';

import { aggregateVersionChainDbConfig } from './aggregateVersionChainDbConfig.js';
import { aggregateVersionChainName } from './aggregateVersionChainName.js';
import {
  EvaluatedAggregateCommandSchema,
  hasInvalidActorIdentity,
  type IEvaluatedAggregateCommand,
} from './evaluatedAggregateCommand.js';
import { initializeBranchHistory } from './initializeBranchHistory/initializeBranchHistory.js';
import {
  publishEvaluatedCommandsTx,
  type IArchiveAppend,
} from './publishEvaluatedCommandsTx.js';
import { readArchiveEnd } from './readArchiveEnd.js';
import { readBranchHistoryPage } from './readBranchHistoryPage.js';
import {
  readPushResolutions,
  type IPushResolutionPage,
} from './readPushResolutions.js';
import type { PushResolutionRequest } from './resolveAggregatePushes.js';
import { validateEvaluatedCommandPublication } from './validateEvaluatedCommandPublication.js';
import '../SystemRepo/registerRepo/systemRepoNamespaces.js';

const migratableDORepoConfig = makeMigratableDORepoConfig({
  migrations: [],
  ...aggregateVersionChainName,
  dbConfig: aggregateVersionChainDbConfig,
});
const { historyHead, archives } = aggregateVersionChainDbConfig.schema;

type IAggregateHistoryError = IZerospinError | IZerospinErrorJson;

/** Immutable evaluated commands supply actor and agent fanout delivery. */
export class AggregateVersionChain extends makeMigratableDORepo(
  DurableObject<Cloudflare.Env>,
  {
    repoType: 'AggregateVersionChain',
    getSystemSpecHash: authoredReleaseRepoRuntime.getSystemSpecHash,
    get managedRuntime() {
      return authoredReleaseRepoRuntime.managedRuntime;
    },
    runInvocation: runWorkerInvocation,
    encodeRpcOutcome: makeWorkerRpcEnvelope,
    namespaceBinding: 'AGGREGATE_VERSION_CHAIN',
    migratableDORepoConfig,
  },
) {
  readonly recoveryRegistry = makeRecoveryRegistry(this.repoAlarms);

  #resolveFanoutActor(actorName: string) {
    return Effect.gen({ self: this }, function* () {
      const aggregateRelease =
        requireAuthoredWorkerConfig().system.aggregates[this.key.aggregateName]
          ?.releases[this.key.aggregateVersion];
      if (aggregateRelease === undefined) {
        return yield* makeZerospinError('aggregate-version-unsupported');
      }
      const actor = aggregateRelease.actors[actorName];
      if (!actor?.session && !actor?.ownerWide && !actor?.membership) {
        return yield* makeZerospinError({
          code: 'actor-version-unsupported',
          message: `Unsupported actor ${actorName} in ${this.key.aggregateName}@${this.key.aggregateVersion}`,
        });
      }
      return actor;
    });
  }

  readonly #actorVersionRepoFanout: IFanoutQueue<
    'actorVersionRepoFanout',
    IAggregateActorVersionKey,
    IEvaluatedAggregateCommand,
    IAggregateHistoryError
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
      identityKey: this.schema.actorVersionRepoFanoutSubscribers.identityKey,
    },
    subscriberIndexColumn:
      this.schema.actorVersionRepoFanoutSubscribers.acknowledgedAggregateIndex,
    subscriberIdentityFromKey: ({ actorName, actorVersion, identity }) =>
      Effect.gen({ self: this }, function* () {
        const actor = yield* this.#resolveFanoutActor(actorName);
        if (actor.version !== actorVersion) {
          return yield* makeZerospinError({
            code: 'actor-version-unsupported',
            message: `Unsupported actor ${actorName}@${actorVersion} in ${this.key.aggregateName}@${this.key.aggregateVersion}`,
          });
        }
        const identityKey = yield* encodeSubscriberIdentity({
          actor,
          identity,
        }).pipe(
          Effect.mapError(() => makeZerospinError('repo-key-encode-failed')),
        );
        return { actorName, identityKey };
      }),
    subscriberKeyFromIdentity: ({ actorName, identityKey }) =>
      Effect.gen({ self: this }, function* () {
        const actor = yield* this.#resolveFanoutActor(actorName);
        const identity = yield* decodeSubscriberIdentity(identityKey);
        return {
          ...this.key,
          actorName,
          actorVersion: actor.version,
          identity,
        };
      }),
    subscriberKeySchema: Schema.toType(AggregateActorVersionKeySchema),
    readTip: () => this.#readHead()?.aggregateIndex ?? 0,
    readPage: page => this.#readPage(page),
    openReceiver: (key, source) =>
      getLocalAggregateActorVersionRepo({ key }).pipe(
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
          identityKey,
          acknowledgedAggregateIndex,
        ) =>
          this.db
            .insert(this.schema.actorVersionRepoFanoutSubscribers)
            .values({ actorName, identityKey, acknowledgedAggregateIndex })
            .onConflictDoNothing()
            .run(),
      }).pipe(effect => makeWorkerRpcEnvelope(effect)),
    );
  }

  async withdrawActorSubscription(
    input: Omit<typeof ImportedActorEnrollment.Type, 'checkpoint'>,
  ) {
    await this.activate();
    return authoredReleaseRepoRuntime.managedRuntime.runPromise(
      makeWorkerRpcEnvelope(
        Effect.gen({ self: this }, function* () {
          const { actorName, actorVersion, identity } = input;
          const actor = yield* this.#resolveFanoutActor(actorName);
          if (actor.version !== actorVersion) {
            return yield* makeZerospinError('actor-version-unsupported');
          }
          if (actor.ownerWide) {
            return yield* makeZerospinError('actor-capability-mismatch');
          }
          const identityKey = yield* encodeSubscriberIdentity({
            actor,
            identity,
          });
          const table = this.schema.actorVersionRepoFanoutSubscribers;
          this.db
            .delete(table)
            .where(
              and(
                eq(table.actorName, actorName),
                eq(table.identityKey, identityKey),
              ),
            )
            .run();
        }),
      ),
    );
  }

  get actorVersionRepoFanout(): IFanoutQueue<
    'actorVersionRepoFanout',
    IAggregateActorVersionKey,
    IEvaluatedAggregateCommand,
    IAggregateHistoryError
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
      name: 'agentVersionChainFanout',
      db: this.db,
      key: this.key,
      recoveryRegistry: this.recoveryRegistry,
      subscriberTable: this.schema.agentVersionChainFanoutSubscribers,
      subscriberIdentityColumns: {
        agentName: this.schema.agentVersionChainFanoutSubscribers.agentName,
        agentVersion:
          this.schema.agentVersionChainFanoutSubscribers.agentVersion,
      },
      subscriberIndexColumn:
        this.schema.agentVersionChainFanoutSubscribers
          .acknowledgedAggregateIndex,
      subscriberIdentityFromKey: ({
        agentName,
        agentVersion,
      }: typeof AggregateAgentProjectionKeySchema.Type) =>
        Effect.succeed({ agentName, agentVersion }),
      subscriberKeyFromIdentity: identity =>
        Effect.succeed({ ...this.key, ...identity }),
      subscriberKeySchema: AggregateAgentProjectionKeySchema,
      readTip: () => this.#readHead()?.aggregateIndex ?? 0,
      readPage: page => this.#readPage(page),
      openReceiver: ({ aggregateId, agentName, agentVersion }) =>
        Effect.succeed({
          receive: (page: IFanoutDelivery<IEvaluatedAggregateCommand>) =>
            this.env.INSTANCE_ROUTER.deliverAggregateAgentProjection(
              { aggregateId, agentName, agentVersion },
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
        this.schema.agentVersionChainFanoutSubscribers,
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
        insert: (tx, agent, acknowledgedAggregateIndex) =>
          tx
            .insert(this.schema.agentVersionChainFanoutSubscribers)
            .values({ ...agent, acknowledgedAggregateIndex })
            .onConflictDoNothing()
            .run(),
      }).pipe(effect => makeWorkerRpcEnvelope(effect)),
    );
  }

  readonly #append = Semaphore.makeUnsafe(1);

  #readHead() {
    return this.db
      .select()
      .from(historyHead)
      .where(eq(historyHead.singletonId, 1))
      .get();
  }

  #archiveRange(aggregateIndex: number) {
    const range = this.db
      .select()
      .from(archives)
      .where(lte(archives.firstAggregateIndex, aggregateIndex))
      .orderBy(desc(archives.firstAggregateIndex))
      .limit(1)
      .get();
    if (range === undefined) {
      throw makeZerospinError('aggregate-archive-directory-missing');
    }
    return {
      firstAggregateIndex: range.firstAggregateIndex,
      lastAggregateIndex: readArchiveEnd(this.db, range.firstAggregateIndex),
    };
  }

  #archiveRepo(firstAggregateIndex: number) {
    return getLocalAggregateVersionArchive({
      key: { ...this.key, firstAggregateIndex },
    });
  }

  #readCommand(aggregateIndex: number) {
    return this.#readPage({
      afterIndex: aggregateIndex - 1,
      maxIndex: aggregateIndex,
    }).pipe(Effect.map(page => page.rows[0]?.row ?? null));
  }

  #readPage(page: { afterIndex: number; maxIndex?: number }): Effect.Effect<
    {
      rows: readonly { row: IEvaluatedAggregateCommand; index: number }[];
      lastIndex: number;
    },
    IAggregateHistoryError
  > {
    return Effect.gen({ self: this }, function* () {
      const lastIndex = this.#readHead()?.aggregateIndex ?? 0;
      const maximum = Math.min(lastIndex, page.maxIndex ?? lastIndex);
      if (page.afterIndex >= maximum) return { rows: [], lastIndex };
      const branch = this.db.select().from(this.schema.branchPoint).get();
      let maxIndex = maximum;
      let rows: readonly IEvaluatedAggregateCommand[];
      if (branch !== undefined && page.afterIndex < branch.caughtUpThrough) {
        maxIndex = Math.min(maxIndex, branch.caughtUpThrough);
        rows = (yield* readBranchHistoryPage(
          this.key,
          branch.predecessorVersion,
          page.afterIndex,
          maxIndex,
        )).rows;
      } else {
        const range = this.#archiveRange(page.afterIndex + 1);
        const archive = yield* this.#archiveRepo(range.firstAggregateIndex);
        maxIndex = Math.min(maxIndex, range.lastAggregateIndex);
        const result = yield* Effect.promise(() =>
          archive.getPage({ afterIndex: page.afterIndex, maxIndex }),
        ).pipe(Effect.flatMap(readRpcEnvelope));
        rows = result.rows;
      }
      let expected = page.afterIndex + 1;
      if (rows.length === 0) {
        return yield* makeZerospinError('aggregate-history-missing');
      }
      for (const command of rows) {
        if (
          command.aggregateIndex !== expected++ ||
          command.aggregateIndex > maxIndex
        ) {
          return yield* makeZerospinError('aggregate-history-missing');
        }
      }
      return {
        rows: rows.map(row => ({ row, index: row.aggregateIndex })),
        lastIndex,
      };
    });
  }

  /*
   * AggregateVersionChain routes one publication across Archive ranges.
   * The caller still owns the logical head after these writes.
   *
   * 1. Select the range for the next position.
   * 2. Handle a definite capacity refusal.
   * 3. Advance only after a successful write.
   */
  #appendToArchives(fresh: readonly IEvaluatedAggregateCommand[]) {
    return Effect.gen({ self: this }, function* () {
      const appends: IArchiveAppend[] = [];
      let remaining = fresh;
      while (remaining.length > 0) {
        // 1 — A previous attempt may already have committed a successor route.
        // Split at that boundary before sending the next batch.
        const first = remaining[0]!;
        const range = this.#archiveRange(first.aggregateIndex);
        const commands = remaining.filter(
          command => command.aggregateIndex <= range.lastAggregateIndex,
        );
        const archive = yield* this.#archiveRepo(range.firstAggregateIndex);
        const envelope = yield* Effect.tryPromise({
          try: () => archive.appendEvaluatedCommands({ commands }),
          catch: cause =>
            makeZerospinError({
              code: 'aggregate-archive-transport-failed',
              cause: prettyUnknownFailure(cause),
            }),
        });
        const result = yield* readRpcEnvelope(envelope).pipe(
          Effect.match({
            onSuccess: () => ({ _tag: 'Success' as const }),
            onFailure: error => ({ _tag: 'Failure' as const, error }),
          }),
        );

        // 2 — Only a valid full-Archive reply identifies a safe split. Persist
        // the new route and retry the same offset in case the page spans it.
        if (
          result._tag === 'Failure' &&
          result.error.code === 'aggregate-version-archive-full'
        ) {
          const { lastAggregateIndex } = yield* Schema.decodeUnknownEffect(
            Schema.Struct({
              lastAggregateIndex: Schema.Number.check(
                Schema.isInt(),
                Schema.isGreaterThanOrEqualTo(0),
              ),
            }),
          )(result.error.extra).pipe(
            mapParseError({
              code: 'aggregate-archive-capacity-invalid',
              prefix: 'Invalid Archive capacity response',
            }),
          );
          if (
            range.lastAggregateIndex !== Number.MAX_SAFE_INTEGER ||
            lastAggregateIndex < range.firstAggregateIndex ||
            lastAggregateIndex < first.aggregateIndex - 1 ||
            lastAggregateIndex >= commands.at(-1)!.aggregateIndex
          ) {
            return yield* makeZerospinError(
              'aggregate-archive-capacity-unavailable',
            );
          }
          this.db.transaction(tx => {
            tx.insert(archives)
              .values({ firstAggregateIndex: lastAggregateIndex + 1 })
              .onConflictDoNothing()
              .run();
          });
          continue;
        }

        // 3 — An uncertain reply leaves this batch eligible for exact redelivery.
        // A new route here could give one position two physical owners.
        if (result._tag === 'Failure') return yield* Effect.fail(result.error);
        appends.push({
          firstAggregateIndex: range.firstAggregateIndex,
          commands,
        });
        remaining = remaining.slice(commands.length);
      }
      return appends;
    });
  }

  override onRepoStartup() {
    return Effect.sync(() => {
      this.db.transaction(tx => {
        const createdHead = tx
          .insert(historyHead)
          .values({
            singletonId: 1,
            aggregateIndex: 0,
            commandId: null,
            dispositionChainHash: genesisDispositionChainHash(),
          })
          .onConflictDoNothing()
          .returning({ singletonId: historyHead.singletonId })
          .get();
        if (createdHead === undefined) return;
        tx.insert(archives)
          .values({ firstAggregateIndex: 1 })
          .onConflictDoNothing()
          .run();
      });
    });
  }

  async initializeBranchHistory(
    checkpoint: IResourceBranchCheckpoint,
  ): Promise<IRpcEnvelope<void, IZerospinErrorJson>> {
    return authoredReleaseRepoRuntime.managedRuntime.runPromise(
      initializeBranchHistory({
        activate: this.activate,
        db: this.db,
        key: this.key,
        checkpoint,
        commitWithRecovery: this.repoAlarms.commitWithRecovery,
      }).pipe(this.#append.withPermits(1), effect =>
        makeWorkerRpcEnvelope(effect),
      ),
    );
  }

  /*
   * AggregateVersionChain publishes a page to Actor and Agent subscribers
   * only after AggregateVersionArchive holds the entire fresh suffix.
   *
   * 1. Validate the publication request.
   * 2. Compare retries with immutable history.
   * 3. Validate and persist the fresh suffix.
   * 4. Expose the new head to subscribers.
   */
  async appendEvaluatedCommands(props: {
    commands: readonly IEvaluatedAggregateCommand[];
  }): Promise<IRpcEnvelope<void, IZerospinErrorJson>> {
    return authoredReleaseRepoRuntime.managedRuntime.runPromise(
      Effect.gen({ self: this }, function* () {
        // 1 — A new branch needs an inherited head before the first local append.
        const { commands } = yield* Schema.decodeUnknownEffect(
          Schema.Struct({
            commands: Schema.Array(
              Schema.toType(EvaluatedAggregateCommandSchema),
            ),
          }),
        )(props, { onExcessProperty: 'error' }).pipe(
          mapParseError({
            code: 'aggregate-evaluated-command-invalid',
            prefix: 'Invalid evaluated command',
          }),
        );
        if (
          commands.some(
            command =>
              command.aggregateId !== this.key.aggregateId ||
              command.aggregateName !== this.key.aggregateName,
          )
        ) {
          return yield* makeZerospinError('aggregate-command-owner-mismatch');
        }
        let previousIndex = 0;
        for (const command of commands) {
          if (command.aggregateIndex <= previousIndex) {
            return yield* makeZerospinError(
              'aggregate-evaluated-command-order-invalid',
            );
          }
          previousIndex = command.aggregateIndex;
        }
        if (commands.some(hasInvalidActorIdentity)) {
          return yield* makeZerospinError(
            'aggregate-submission-identity-invalid',
          );
        }
        yield* Effect.promise(this.activate);
        const aggregateRelease =
          requireAuthoredWorkerConfig().system.aggregates[
            this.key.aggregateName
          ]?.releases[this.key.aggregateVersion];
        if (
          aggregateRelease?.branchFrom &&
          !this.db.select().from(this.schema.branchPoint).get()
        ) {
          return yield* makeZerospinError({
            code: 'aggregate-branch-history-uninitialized',
            extra: { retryable: true },
          });
        }

        // 2 — Serializing comparison with append keeps two overlapping retries
        // from claiming different content for the next index.
        const head = this.#readHead()?.aggregateIndex ?? 0;
        for (const command of commands) {
          if (command.aggregateIndex <= head) {
            const retained = yield* this.#readCommand(command.aggregateIndex);
            if (!isEqual(retained, command)) {
              return yield* makeZerospinError(
                'aggregate-evaluated-command-mismatch',
              );
            }
          }
        }

        // 3 — Validate the whole suffix before any Archive can commit part of it.
        // A retry can encounter durable rows above the published head.
        const fresh = commands.filter(command => command.aggregateIndex > head);
        const last = fresh.at(-1);
        if (last === undefined) return;
        yield* validateEvaluatedCommandPublication({
          commands: fresh,
          publishedThrough: head,
          db: this.db,
          aggregateVersion: this.key.aggregateVersion,
          aggregateRelease,
        });
        const appends = yield* this.#appendToArchives(fresh);

        // 4 — Arm recovery before committing the head. Only this acknowledgement
        // lets AggregateVersionRepo remove the pending page.
        yield* publishEvaluatedCommandsTx(this.db, {
          aggregateVersion: this.key.aggregateVersion,
          appends,
          last,
        }).pipe(this.repoAlarms.commitWithRecovery);
      }).pipe(this.#append.withPermits(1), effect =>
        makeWorkerRpcEnvelope(effect),
      ),
    );
  }

  async readPushResolutions(
    request: typeof PushResolutionRequest.Type,
  ): Promise<IRpcEnvelope<IPushResolutionPage, IZerospinErrorJson>> {
    return authoredReleaseRepoRuntime.managedRuntime.runPromise(
      readPushResolutions({
        key: this.key,
        db: this.db,
        activate: this.activate,
        request,
      }).pipe(effect => makeWorkerRpcEnvelope(effect)),
    );
  }

  async getEvaluatedCommand(props: {
    aggregateIndex: number;
  }): Promise<
    IRpcEnvelope<IEvaluatedAggregateCommand | null, IZerospinErrorJson>
  > {
    return authoredReleaseRepoRuntime.managedRuntime.runPromise(
      Effect.gen({ self: this }, function* () {
        const { aggregateIndex } = yield* Schema.decodeUnknownEffect(
          Schema.Struct({
            aggregateIndex: Schema.Number.check(
              Schema.isInt(),
              Schema.isGreaterThan(0),
            ),
          }),
        )(props).pipe(
          mapParseError({
            code: 'aggregate-result-cursor-invalid',
            prefix: 'Invalid result cursor',
          }),
        );
        yield* Effect.promise(this.activate);
        return yield* this.#readCommand(aggregateIndex);
      }).pipe(effect => makeWorkerRpcEnvelope(effect)),
    );
  }

  /** Pure bounded evaluated history, independent of current authored release availability. */
  async getEvaluatedCommandPage(props: {
    afterIndex: number;
    maxIndex?: number;
  }): Promise<
    IRpcEnvelope<
      { rows: readonly IEvaluatedAggregateCommand[]; lastIndex: number },
      IZerospinErrorJson
    >
  > {
    return authoredReleaseRepoRuntime.managedRuntime.runPromise(
      Effect.gen({ self: this }, function* () {
        const page = yield* Schema.decodeUnknownEffect(
          Schema.Struct({
            afterIndex: Schema.Number.check(
              Schema.isInt(),
              Schema.isBetween({
                minimum: 0,
                maximum: Number.MAX_SAFE_INTEGER,
              }),
            ),
            maxIndex: Schema.optionalKey(
              Schema.Number.check(
                Schema.isInt(),
                Schema.isBetween({
                  minimum: 0,
                  maximum: Number.MAX_SAFE_INTEGER,
                }),
              ),
            ),
          }),
        )(props, { onExcessProperty: 'error' }).pipe(
          mapParseError({
            code: 'aggregate-result-cursor-invalid',
            prefix: 'Invalid Aggregate history page',
          }),
        );
        yield* Effect.promise(this.activate);
        const retained = yield* this.#readPage(page);
        return {
          rows: retained.rows.map(entry => entry.row),
          lastIndex: retained.lastIndex,
        };
      }).pipe(effect => makeWorkerRpcEnvelope(effect)),
    );
  }
}
