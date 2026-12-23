import { buildCommandContinuation } from '@zerospin/core/contracts/buildCommandContinuation';
import {
  AgentAggregateSubmissionSchema,
  DirectSystemAggregateCommandSchema,
  type AggregateNodePushSchema,
} from '@zerospin/core/contracts/CommandSchema';
import { VersionSchema } from '@zerospin/core/declaration/VersionSchema';
import { provideReleaseLayer } from '@zerospin/core/execution/provideReleaseLayer';
import { PREPARE_AGGREGATE_REPLAY_PATH } from '@zerospin/core/system/ownerReleaseDeployment';
import { readRpcEnvelope } from '@zerospin/core/utils/readRpcEnvelope';
import {
  makeZerospinError,
  mapParseError,
  type IZerospinError,
  type IZerospinErrorJson,
} from '@zerospin/error';
import { type IRpcEnvelope } from '@zerospin/logger';
import { deserialize, serialize } from 'capnweb';
import { DurableObject, RpcTarget } from 'cloudflare:workers';
import { asc, isNull } from 'drizzle-orm';
import * as Deferred from 'effect/Deferred';
import * as Effect from 'effect/Effect';
import * as Exit from 'effect/Exit';
import * as Schema from 'effect/Schema';

import { readActiveProducerPosition } from '../agentNodeProducer/agentNodeProducerPosition.js';
import {
  AgentNodeVersionSchema,
  type IAgentNodeVersion,
} from '../agentNodeProducer/AgentNodeVersionSchema.js';
import { transitionAgentNodeProducerTx } from '../agentNodeProducer/transitionAgentNodeProducerTx.js';
import type { IAggregateReplayAdapterRequest } from '../aggregateReplayAdapter/AggregateReplayAdapterRequestSchema.js';
import {
  dispatchAggregateReplayAdapter,
  type ICallAggregateReplaySourceAdapter,
} from '../aggregateReplayAdapter/dispatchAggregateReplayAdapter.js';
import type { IEvaluatedAggregateCommand } from '../AggregateVersionChain/evaluatedAggregateCommand.js';
import type { aggregateVersionRepoNameUtils } from '../AggregateVersionRepo/aggregateVersionRepoName.js';
import { getAggregateVersionRepo } from '../AggregateVersionRepo/getAggregateVersionRepo.js';
import type {
  IAggregateOriginalCommandSubscriber,
  IAggregateVersionRepo,
} from '../AggregateVersionRepo/types.js';
import type { IPreparedAggregateReplayPayload } from '../AggregateVersionRepo/utils/resolveAggregateExecution.js';
import { admitRecordedCommandFromAggregateChain } from '../commandOperations/admitRecordedCommand.js';
import { makeCommandDeliveryQueue } from '../commandOperations/makeCommandDeliveryQueue.js';
import {
  aggregateCommandProducer,
  deliveryPositionSchema,
  serviceCommandProducer,
} from '../commandOperations/recordedCommandProducer.js';
import { makeInvocationDispatch } from '../externalOperations/makeInvocationDispatch.js';
import {
  makeFanoutQueue,
  type IFanoutQueue,
  type IFanoutRepo,
} from '../makeFanoutQueue/makeFanoutQueue.js';
import { makeMigratableDORepo } from '../makeMigratableDORepo/makeMigratableDORepo.js';
import {
  makeOutboxQueue,
  type IWorkerOutboxQueue,
} from '../makeOutboxQueue/makeOutboxQueue.js';
import { makeRecoveryRegistry } from '../makeRecoveryRegistry/makeRecoveryRegistry.js';
import { ownerReleaseFetch } from '../ownerOperations/ownerReleaseFetch.js';
import { getAggregateVersionChain } from '../ownerOperations/releaseRepoNamespaces.js';
import { runOwnerOperation } from '../ownerOperations/runOwnerOperation.js';
import {
  validateReleaseAdmission,
  type AggregateAdmissionInputSchema,
} from '../ownerOperations/validateReleaseAdmission.js';
import { AggregateVersionChains } from '../repoServices/AggregateVersionChains.js';
import '../SystemRepo/registerRepo/systemRepoNamespaces.js';
import { resourcePageRequest } from '../resourceBranch/readResourceChangePage.js';
import type {
  IResourceBranchCursor,
  IResourceBranchPage,
} from '../resourceBranch/resourceBranch.js';
import {
  makeWorkerRpcEnvelope,
  runWorkerInvocation,
} from '../runWorkerInvocation/runWorkerInvocation.js';
import {
  makeChainReleaseWork,
  type IChainWorkStep,
} from '../SystemRepo/releaseUse/makeChainReleaseWork.js';
import {
  frameworkWorkerRuntime,
  readAuthoredWorkerConfig,
  readExecutingSystemSpec,
  runWorkerPromise,
} from '../workerConfiguration/workerConfiguration.js';

import { acknowledgeAggregateBranch } from './acknowledgeAggregateBranch/acknowledgeAggregateBranch.js';
import {
  admitAggregateAgentCommandTx,
  matchesAggregateAgentProducer,
} from './admitAggregateAgentCommandTx.js';
import { admitCommandContinuation } from './admitCommandContinuation.js';
import { admitDirectSystemAggregateCommandTx } from './admitDirectSystemAggregateCommandTx.js';
import {
  admitExternalContinuation,
  type IAggregateExternalContinuation,
} from './admitExternalContinuation.js';
import { admitFromAggregateNode } from './admitFromAggregateNode/admitFromAggregateNode.js';
import {
  admitRecordedAggregateCommand,
  readRecordedAggregateCommandAdmission,
} from './admitRecordedAggregateCommand.js';
import { aggregateChainDbConfig } from './aggregateChainDbConfig.js';
import { aggregateChainMigratableDORepoConfig } from './aggregateChainMigratableDORepoConfig.js';
import { compactAggregateHistory } from './compactAggregateHistory.js';
import {
  pendingAggregateBranches,
  readAggregateEnrollment,
} from './enrollAggregateRelease.js';
import { enrollAggregateReleases } from './enrollAggregateReleases/enrollAggregateReleases.js';
import { executeCommandsThrough } from './executeCommandsThrough/executeCommandsThrough.js';
import { executeDirectSystemCommand } from './executeDirectSystemCommand/executeDirectSystemCommand.js';
import { initializeAgentNodes } from './initializeAgentNodes.js';
import { inspectAggregateReleaseWork } from './inspectAggregateReleaseWork.js';
import { readAdmittedAggregateCommand } from './readAdmittedAggregateCommand.js';
import { readAggregateBranchPage } from './readAggregateBranchPage/readAggregateBranchPage.js';
import { readAggregateCommand } from './readAggregateCommand.js';
import { readAggregatePredecessor } from './readAggregatePredecessor.js';
import { readDeliverableAggregateCommand } from './readDeliverableAggregateCommand.js';
import { readReplayPage } from './readReplayPage.js';
import { recordOriginalCommandOutcomeTx } from './recordOriginalCommandOutcomeTx.js';
import { registerAggregateNodeTx } from './registerAggregateNodeTx.js';
import type { IAdmittedAggregateCommand } from './types.js';

export class AggregateChain
  extends makeMigratableDORepo(DurableObject<Cloudflare.Env>, {
    repoType: 'AggregateChain',
    getSystemSpecHash: () => readExecutingSystemSpec().hash,
    managedRuntime: frameworkWorkerRuntime,
    runInvocation: runWorkerInvocation,
    encodeRpcOutcome: makeWorkerRpcEnvelope,
    namespaceBinding: 'AGGREGATE_CHAIN',
    migratableDORepoConfig: aggregateChainMigratableDORepoConfig,
  })
  implements IFanoutRepo<'replayCommandsFanout', IAggregateVersionRepo>
{
  readonly recoveryRegistry = makeRecoveryRegistry(this.repoAlarms);
  readonly #releaseWork = makeChainReleaseWork({
    repoType: 'AggregateChain',
    repoName: this.name,
    durableObjectId: this.ctx.id.toString(),
    release: aggregateVersion => ({
      aggregateName: this.key.aggregateName,
      aggregateVersion,
    }),
    inspectWork: version =>
      inspectAggregateReleaseWork(this.db, this.key, version),
  });

  inspectReleaseWork(
    version: number,
    registrationId: string,
  ): Promise<
    IRpcEnvelope<
      { durableObjectId: string; work: readonly IChainWorkStep[] },
      IZerospinErrorJson
    >
  > {
    return runWorkerPromise(
      this.#releaseWork
        .inspect(version, registrationId)
        .pipe(makeWorkerRpcEnvelope),
    );
  }

  constructor(ctx: DurableObjectState, workerEnv: Cloudflare.Env) {
    super(ctx, workerEnv);
    this.recoveryRegistry.register(
      'initializeAggregateBranches',
      this.#initializeBranches,
    );
    this.recoveryRegistry.register(
      'initializeAgentNodes',
      this.#initializeAgentNodes,
    );
  }

  /** Finish every durable import, including pins owned by a release removed from ordinary fanout. */
  readonly #initializeBranches = Effect.gen({ self: this }, function* () {
    const pending = pendingAggregateBranches(this.db);
    const outcomes = yield* Effect.forEach(
      pending.all(),
      ({ aggregateVersion }) =>
        getAggregateVersionRepo({
          key: { ...this.key, aggregateVersion },
        }).pipe(
          Effect.flatMap(child => Effect.promise(() => child.awaitStartup())),
          Effect.flatMap(readRpcEnvelope),
          Effect.exit,
        ),
      { concurrency: 'unbounded' },
    );
    yield* Exit.asVoidAll(outcomes);
    // Another pinned branch can enroll while a child startup is in flight.
    if (!pending.get()) {
      yield* this.recoveryRegistry.release('initializeAggregateBranches');
    }
  });

  protected readonly callAggregateReplaySourceAdapter: ICallAggregateReplaySourceAdapter =
    async (request, signal) => {
      const { aggregateName, aggregateVersion } = request.command;
      const headers = new Headers();
      const service = ownerReleaseFetch(this.env, request.command, headers);
      if (!service) {
        throw makeZerospinError({
          code: 'aggregate-replay-adapter-source-unavailable',
          message: `No registered release binding for ${aggregateName}@${aggregateVersion}`,
        });
      }
      const response: Response = await service.fetch(
        new Request(
          new URL(
            PREPARE_AGGREGATE_REPLAY_PATH,
            'https://owner-release.internal',
          ),
          {
            method: 'POST',
            body: serialize(request),
            headers,
            signal,
          },
        ),
      );
      if (!response.ok) {
        throw makeZerospinError({
          code: 'aggregate-replay-adapter-source-failed',
          message: `Adapter Worker for ${aggregateName}@${aggregateVersion} returned ${response.status}`,
        });
      }
      return deserialize(await response.text());
    };

  #scheduledAgentsInitialized = false;

  readonly #initializeAgentNodes = Effect.gen({ self: this }, function* () {
    if (this.#scheduledAgentsInitialized) {
      return;
    }
    yield* initializeAgentNodes({
      key: this.key,
      recoveryRegistry: this.recoveryRegistry,
    });
    this.#scheduledAgentsInitialized = true;
  });

  readonly #listedReleases: { aggregateVersion: number }[] = [];

  get #replayAggregateVersions() {
    return this.#listedReleases.map(release => release.aggregateVersion);
  }

  /**
   * Fanout: AggregateChain → AggregateVersionRepo.
   *
   * WHO: replaySubscribers whose aggregate release is currently authored.
   * LOG: the contiguous finalized command prefix in aggregateIndex order.
   * DELIVER: VAR subscriber.receive(delivery); acknowledgement follows its durable commit.
   * ENROLL: Activation pins each branch's compaction floor and fixes each rebuild's replay watermark.
   */
  readonly #replayCommandsFanout: IFanoutQueue<
    'replayCommandsFanout',
    {
      systemId: string;
      aggregateId: string;
      aggregateName: string;
      aggregateVersion: number;
    },
    IAdmittedAggregateCommand,
    IZerospinError | IZerospinErrorJson
  > = makeFanoutQueue({
    RpcTarget,
    managedRuntime: frameworkWorkerRuntime,
    runInvocation: runWorkerInvocation,
    background: promise => this.ctx.waitUntil(promise),
    encodeRpcOutcome: makeWorkerRpcEnvelope,
    concurrency: 100,
    name: 'replayCommandsFanout',
    recoveryRegistry: this.recoveryRegistry,
    db: this.db,
    readPage: page => this.#readReplayPage(page),
    acknowledge: tx =>
      compactAggregateHistory(tx, this.#replayAggregateVersions),
    subscriberTable: this.schema.replaySubscribers,
    subscriberIdentityColumns: {
      aggregateVersion: this.schema.replaySubscribers.aggregateVersion,
    },
    subscriberIndexColumn:
      this.schema.replaySubscribers.acknowledgedAggregateIndex,
    subscriberPrefixColumn:
      this.schema.replaySubscribers.initializationThroughIndex,
    subscribersWhere: [
      isNull(this.schema.replaySubscribers.pendingBranchFloor),
    ],
    subscriberIdentityFromKey: key =>
      Effect.succeed({ aggregateVersion: key.aggregateVersion }),
    subscriberKeyFromIdentity: identity =>
      Effect.succeed({ ...this.key, ...identity }),
    availableSubscriberIdentities: this.#listedReleases,
    subscriberKeySchema: Schema.Struct({
      systemId: Schema.String,
      aggregateId: Schema.String,
      aggregateName: Schema.String,
      aggregateVersion: VersionSchema,
    }),
    key: this.key,
    openReceiver: key =>
      getAggregateVersionRepo({ key }).pipe(
        Effect.map(repo => ({
          receive: (
            page: Parameters<IAggregateVersionRepo['replayCommands']>[0],
          ) => repo.replayCommands(page),
        })),
      ),
  });

  /** Read replay input without transferring the Chain's queue to the consuming release. */
  readReplayPage(page: { afterIndex: number; maxIndex?: number }) {
    return this.#replayCommandsFanout.getPage(page);
  }

  subscribeReplay(
    props: Parameters<AggregateChain['replayCommandsFanout']['subscribe']>[0],
  ) {
    return this.#replayCommandsFanout.subscribe(props);
  }

  get replayCommandsFanout(): IFanoutQueue<
    'replayCommandsFanout',
    {
      systemId: string;
      aggregateId: string;
      aggregateName: string;
      aggregateVersion: number;
    },
    IAdmittedAggregateCommand,
    IZerospinError | IZerospinErrorJson
  > {
    return this.#replayCommandsFanout;
  }

  #finalizationAdvanced = Deferred.makeUnsafe<void>();

  readonly #finalizeCommandOutbox: IWorkerOutboxQueue<
    'finalizeCommandOutbox',
    IAdmittedAggregateCommand,
    readonly IEvaluatedAggregateCommand[],
    IZerospinError | IZerospinErrorJson
  > = makeOutboxQueue({
    RpcTarget,
    managedRuntime: frameworkWorkerRuntime,
    runInvocation: runWorkerInvocation,
    background: promise => this.ctx.waitUntil(promise),
    name: 'finalizeCommandOutbox',
    pageSize: 1,
    db: this.db,
    recoveryRegistry: this.recoveryRegistry,
    outboxTable: this.schema.commands,
    indexColumnName: 'aggregateIndex',
    storage: {
      hasPending: () => readDeliverableAggregateCommand(this.db) !== undefined,
      readPage: (throughIndex?: number) => {
        const row = readDeliverableAggregateCommand(this.db, throughIndex);
        return row === undefined
          ? []
          : [
              {
                row: readAdmittedAggregateCommand(row, this.key),
                index: row.aggregateIndex,
              },
            ];
      },
      acknowledge: (
        indices: readonly number[],
        evaluatedCommands: readonly IEvaluatedAggregateCommand[],
      ) =>
        recordOriginalCommandOutcomeTx(
          this.db,
          indices,
          evaluatedCommands,
          this.key,
        ),
    },
    subscriber: (
      rows,
    ): Effect.Effect<
      Pick<IAggregateOriginalCommandSubscriber, 'receive'>,
      Effect.Error<ReturnType<typeof aggregateVersionRepoNameUtils.makeName>>,
      never
    > =>
      Effect.gen({ self: this }, function* () {
        const command = rows[0];
        if (rows.length !== 1 || command === undefined) {
          return yield* Effect.die(
            new Error('Original outbox delivery must contain its selected row'),
          );
        }
        const repo = yield* getAggregateVersionRepo({
          key: { ...this.key, aggregateVersion: command.aggregateVersion },
        });
        return {
          receive: (commands: readonly IAdmittedAggregateCommand[]) =>
            repo.deliverCommands(commands),
        };
      }),
    // Original delivery keeps recovery until replay owns its own durable wake.
    afterAcknowledge: () =>
      Effect.gen({ self: this }, function* () {
        const advanced = this.#finalizationAdvanced;
        this.#finalizationAdvanced = Deferred.makeUnsafe<void>();
        yield* Deferred.succeed(advanced, undefined);
        if (pendingAggregateBranches(this.db).get()) {
          yield* this.recoveryRegistry.hold('initializeAggregateBranches');
        }
        yield* this.#replayCommandsFanout.producerLease;
        yield* this.#commandOperationQueue.producerLease;
        yield* this.#invocationDispatch
          .wake()
          .pipe(
            Effect.ensuring(
              this.#replayCommandsFanout.wake().pipe(Effect.exit),
            ),
            Effect.ensuring(
              this.#commandOperationQueue.wake().pipe(Effect.exit),
            ),
          );
      }).pipe(Effect.scoped),
  });

  get finalizeCommandOutbox(): IWorkerOutboxQueue<
    'finalizeCommandOutbox',
    IAdmittedAggregateCommand,
    readonly IEvaluatedAggregateCommand[],
    IZerospinError | IZerospinErrorJson
  > {
    return this.#finalizeCommandOutbox;
  }

  readonly #commandOperationQueue = makeCommandDeliveryQueue({
    managedRuntime: frameworkWorkerRuntime,
    runInvocation: runWorkerInvocation,
    background: promise => this.ctx.waitUntil(promise),
    db: this.db,
    source: this.key,
    admit: delivery =>
      admitRecordedCommandFromAggregateChain({ source: this.key, delivery }),
    recoveryRegistry: this.recoveryRegistry,
    outboxTable: this.schema.commandOperationOutbox,
    indexColumnName: 'aggregateIndex',
    readPending: () => {
      const rows = this.db
        .select()
        .from(this.schema.commandOperationOutbox)
        .orderBy(
          asc(this.schema.commandOperationOutbox.aggregateIndex),
          asc(this.schema.commandOperationOutbox.operationIndex),
        )
        .all();
      return rows.map(row => {
        const {
          aggregateIndex: sourceIndex,
          aggregateVersion: _emittingVersion,
          continuationFailure,
          ...delivery
        } = Schema.decodeUnknownSync(
          aggregateChainDbConfig.tables.commandOperationOutbox.codec,
        )(row);
        return {
          ...delivery,
          sourceIndex,
          ...(continuationFailure === null ? {} : { continuationFailure }),
        };
      });
    },
    acknowledge: (delivery, outcome) =>
      Effect.gen({ self: this }, function* () {
        const recorded = delivery.command;
        const prepared = recorded.continuation;
        if (prepared !== undefined) {
          yield* this.#releaseWork.admission(prepared.ownerVersion);
        }
        const continuation =
          prepared === undefined
            ? null
            : delivery.continuationFailure !== undefined
              ? delivery.continuationFailure
              : yield* runOwnerOperation({
                  env: this.env,
                  release: {
                    aggregateName: this.key.aggregateName,
                    aggregateVersion: prepared.ownerVersion,
                  },
                  request: { recorded, outcome },
                  local: Effect.gen({ self: this }, function* () {
                    const config = readAuthoredWorkerConfig();
                    const release =
                      config?.system.aggregates[this.key.aggregateName]
                        ?.releases[prepared.ownerVersion];
                    if (config === undefined || release === undefined) {
                      return yield* makeZerospinError(
                        'command-continuation-owner-unavailable',
                      );
                    }
                    const context = yield* config.managedRuntime.contextEffect;
                    return yield* provideReleaseLayer(
                      release,
                      buildCommandContinuation(release, { recorded, outcome }),
                    ).pipe(Effect.provideContext(context));
                  }),
                });
        yield* admitCommandContinuation(this.db, {
          continuation,
          delivery,
          key: this.key,
          producerLease: this.#finalizeCommandOutbox.producerLease,
        }).pipe(
          Effect.ensuring(this.#finalizeCommandOutbox.wake().pipe(Effect.exit)),
        );
      }).pipe(Effect.scoped),
  });

  readonly #invocationDispatch = makeInvocationDispatch({
    db: this.db,
    recoveryRegistry: this.recoveryRegistry,
    background: effect => this.ctx.waitUntil(runWorkerPromise(effect)),
    progress: this.schema.externalInvocationProgress,
    progressVersion: this.schema.externalInvocationProgress.aggregateVersion,
    outbox: this.schema.externalOperationOutbox,
    outboxVersion: this.schema.externalOperationOutbox.aggregateVersion,
    enqueue: (aggregateVersion, row) =>
      Effect.gen({ self: this }, function* () {
        const { aggregateVersion: _version, ...assignment } =
          yield* aggregateChainDbConfig.tables.externalOperationOutbox.decodeRow(
            row,
          );
        const repo = yield* getAggregateVersionRepo({
          key: { ...this.key, aggregateVersion },
        });
        return yield* Effect.promise(() =>
          repo.enqueueInvocation(assignment),
        ).pipe(Effect.flatMap(readRpcEnvelope));
      }),
  });

  async getAggregateCommand(props: {
    aggregateIndex: number;
  }): Promise<
    IRpcEnvelope<IAdmittedAggregateCommand | null, IZerospinErrorJson>
  > {
    return runWorkerPromise(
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
            code: 'aggregate-input-cursor-invalid',
            prefix: 'Invalid admitted input cursor',
          }),
        );
        return yield* readAggregateCommand({
          db: this.db,
          key: this.key,
          aggregateIndex,
        });
      }).pipe(
        Effect.provideService(AggregateVersionChains, {
          getRepo: acquisition => getAggregateVersionChain(acquisition),
        }),
        effect => makeWorkerRpcEnvelope(effect),
      ),
    );
  }

  /** Return the rebuild predecessor and the watermark saved at enrollment. */
  async prepareAggregatePredecessor(props: {
    aggregateVersion: number;
  }): Promise<
    IRpcEnvelope<
      { aggregateVersion: number; aggregateIndex: number },
      IZerospinErrorJson
    >
  > {
    return runWorkerPromise(
      readAggregatePredecessor(
        this.db,
        this.key.aggregateName,
        props,
        this.recoveryRegistry,
      ).pipe(makeWorkerRpcEnvelope),
    );
  }

  /** Only the shared Chain can resolve a hosted predecessor. Never read beyond enrollment. */
  async readPredecessorHistoryPage(props: {
    aggregateVersion: number;
    afterIndex: number;
    maxIndex: number;
  }): Promise<
    IRpcEnvelope<
      { rows: readonly IEvaluatedAggregateCommand[]; lastIndex: number },
      IZerospinErrorJson
    >
  > {
    return runWorkerPromise(
      Effect.gen({ self: this }, function* () {
        const index = Schema.Number.check(
          Schema.isInt(),
          Schema.isBetween({ minimum: 0, maximum: Number.MAX_SAFE_INTEGER }),
        );
        const { aggregateVersion, afterIndex, maxIndex } =
          yield* Schema.decodeUnknownEffect(
            Schema.Struct({
              aggregateVersion: VersionSchema,
              afterIndex: index,
              maxIndex: index,
            }),
          )(props, { onExcessProperty: 'error' }).pipe(
            mapParseError({
              code: 'aggregate-branch-cursor-invalid',
              prefix: 'Invalid inherited Aggregate history page',
            }),
          );
        const enrollment = yield* readAggregateEnrollment(
          this.db,
          this.key.aggregateName,
          aggregateVersion,
          this.recoveryRegistry,
        );
        const predecessor = enrollment?.branchFrom ?? enrollment?.rebuildFrom;
        if (
          !enrollment ||
          predecessor == null ||
          predecessor >= aggregateVersion
        ) {
          return yield* makeZerospinError('aggregate-predecessor-unavailable');
        }
        // While importing resources, the final checkpoint can advance up to the admitted tip.
        const through =
          enrollment.pendingBranchFloor === null
            ? enrollment.initializationThroughIndex
            : (this.db.select().from(this.schema.commandProgress).get()
                ?.admittedThroughIndex ?? 0);
        if (afterIndex > maxIndex || maxIndex > through) {
          return yield* makeZerospinError(
            'aggregate-branch-history-page-out-of-range',
          );
        }
        const history = yield* getAggregateVersionChain({
          key: { ...this.key, aggregateVersion: predecessor },
        });
        const page = yield* Effect.promise(() =>
          history.getEvaluatedCommandPage({ afterIndex, maxIndex }),
        ).pipe(Effect.flatMap(readRpcEnvelope));
        return {
          rows: page.rows,
          lastIndex: Math.min(page.lastIndex, through),
        };
      }).pipe(makeWorkerRpcEnvelope),
    );
  }

  /** Read one resource page from the declared predecessor at or beyond the pinned floor. */
  async readAggregateBranchPage(props: {
    aggregateVersion: number;
    cursor: IResourceBranchCursor | null;
  }): Promise<IRpcEnvelope<IResourceBranchPage, IZerospinErrorJson>> {
    return runWorkerPromise(
      Effect.gen({ self: this }, function* () {
        const { aggregateVersion, cursor } = yield* Schema.decodeUnknownEffect(
          Schema.Struct({
            aggregateVersion: VersionSchema,
            cursor: resourcePageRequest.fields.cursor,
          }),
        )(props).pipe(
          mapParseError({
            code: 'aggregate-branch-cursor-invalid',
            prefix: 'Invalid Aggregate branch page request',
          }),
        );
        return yield* readAggregateBranchPage({
          recoveryRegistry: this.recoveryRegistry,
          aggregateVersion,
          cursor,
          db: this.db,
          key: this.key,
        });
      }).pipe(makeWorkerRpcEnvelope),
    );
  }

  /** Start suffix replay once both resources and evaluated history can serve the inherited prefix. */
  async acknowledgeAggregateBranch(props: {
    aggregateVersion: number;
    caughtUpThrough: number;
  }): Promise<IRpcEnvelope<void, IZerospinErrorJson>> {
    return runWorkerPromise(
      Effect.gen({ self: this }, function* () {
        const { aggregateVersion, caughtUpThrough } =
          yield* Schema.decodeUnknownEffect(
            Schema.Struct({
              aggregateVersion: VersionSchema,
              caughtUpThrough: Schema.Number.check(
                Schema.isInt(),
                Schema.isGreaterThanOrEqualTo(0),
              ),
            }),
          )(props).pipe(
            mapParseError({
              code: 'aggregate-branch-checkpoint-invalid',
              prefix: 'Invalid Aggregate branch checkpoint',
            }),
          );
        return yield* acknowledgeAggregateBranch({
          aggregateVersion,
          caughtUpThrough,
          db: this.db,
          listedAggregateVersions: () => this.#replayAggregateVersions,
          replayCommandsFanout: this.#replayCommandsFanout,
        });
      }).pipe(makeWorkerRpcEnvelope),
    );
  }

  /** Wait for the prefix commit while the original outbox continues delivering. */
  readonly #awaitFinalizedPrefix = (aggregateIndex: number) =>
    Effect.gen({ self: this }, function* () {
      const readProgress = () =>
        this.db.select().from(this.schema.commandProgress).get();
      let progress = readProgress();
      if (progress === undefined) {
        return yield* makeZerospinError('aggregate-command-progress-missing');
      }
      if (progress.finalizedThroughIndex >= aggregateIndex) return;
      yield* this.#finalizeCommandOutbox.wake();
      for (;;) {
        const advanced = this.#finalizationAdvanced;
        progress = readProgress();
        if (progress === undefined) {
          return yield* makeZerospinError('aggregate-command-progress-missing');
        }
        if (progress.finalizedThroughIndex >= aggregateIndex) return;
        yield* Deferred.await(advanced);
      }
    }).pipe(
      Effect.timeoutOrElse({
        duration: '5 seconds',
        orElse: () =>
          Effect.fail(
            makeZerospinError({
              code: 'aggregate-predecessor-finalization-pending',
              extra: { retryable: true },
            }),
          ),
      }),
    );

  /** Complete the named predecessor's publication through the enrolled watermark. */
  async catchupAggregatePredecessor(props: {
    aggregateVersion: number;
  }): Promise<IRpcEnvelope<void, IZerospinErrorJson>> {
    return runWorkerPromise(
      Effect.gen({ self: this }, function* () {
        const point = yield* readAggregatePredecessor(
          this.db,
          this.key.aggregateName,
          props,
          this.recoveryRegistry,
        );
        if (point.aggregateIndex === 0) return;
        yield* this.#awaitFinalizedPrefix(point.aggregateIndex);
        const key = { ...this.key, aggregateVersion: point.aggregateVersion };
        const history = yield* getAggregateVersionChain({ key });
        const publishedThrough = () =>
          Effect.promise(() =>
            history.getEvaluatedCommandPage({ afterIndex: 0, maxIndex: 0 }),
          ).pipe(
            Effect.flatMap(readRpcEnvelope),
            Effect.map(page => page.lastIndex),
          );
        if ((yield* publishedThrough()) >= point.aggregateIndex) return;
        const catchup = yield* getAggregateVersionRepo({ key }).pipe(
          Effect.flatMap(repo =>
            Effect.promise(() => repo.catchupCommands(point.aggregateIndex)),
          ),
          Effect.flatMap(readRpcEnvelope),
          Effect.exit,
        );
        // A cold predecessor can publish the prefix before a later replay fails.
        if (
          Exit.isFailure(catchup) &&
          (yield* publishedThrough()) < point.aggregateIndex
        ) {
          return yield* Effect.failCause(catchup.cause);
        }
      }).pipe(makeWorkerRpcEnvelope),
    );
  }

  /** Prepare input for an older release using the exact finalized entry retained by this Chain. */
  async prepareAggregateReplayAdapter(
    request: IAggregateReplayAdapterRequest,
  ): Promise<
    IRpcEnvelope<IPreparedAggregateReplayPayload, IZerospinErrorJson>
  > {
    return runWorkerPromise(
      dispatchAggregateReplayAdapter({
        request,
        key: this.key,
        readFinalizedCommand: aggregateIndex =>
          this.#readReplayPage({
            afterIndex: aggregateIndex - 1,
            maxIndex: aggregateIndex,
          }).pipe(Effect.map(page => page.rows[0]?.row ?? null)),
        callSourceAdapter: this.callAggregateReplaySourceAdapter,
      }).pipe(makeWorkerRpcEnvelope),
    );
  }

  /** Capture admission once and request original progress through that bounded position. */
  async executeCommandsThrough(
    aggregateIndex?: number,
  ): Promise<IRpcEnvelope<void, IZerospinErrorJson>> {
    return runWorkerPromise(
      executeCommandsThrough({
        db: this.db,
        aggregateIndex,
        finalizeCommandOutbox: this.#finalizeCommandOutbox,
      }).pipe(effect => makeWorkerRpcEnvelope(effect)),
    );
  }

  readonly #enrollReleases = enrollAggregateReleases({
    db: this.db,
    key: this.key,
    recoveryRegistry: this.recoveryRegistry,
    listedReleases: this.#listedReleases,
  });

  /** Refresh both replay fanout and compaction before opening a newly registered release. */
  async enrollAggregateReleases() {
    return runWorkerPromise(this.#enrollReleases.pipe(makeWorkerRpcEnvelope));
  }

  /** Register Aggregate membership, enroll authored releases and retain recovery before admitting events. */

  override onRepoStartup() {
    return Effect.gen({ self: this }, function* () {
      // SystemRepo resolves the serving selection even during a Worker code update.
      yield* this.recoveryRegistry.hold('initializeAgentNodes');
      const systemRepo = this.env.SYSTEM_REPO.getByName('system');
      yield* Effect.promise(() =>
        systemRepo.registerAggregate({
          aggregateName: this.key.aggregateName,
          aggregateId: this.key.aggregateId,
        }),
      ).pipe(Effect.flatMap(readRpcEnvelope));
      yield* this.recoveryRegistry.hold('finalizeCommandOutbox');
      yield* this.#enrollReleases;
      yield* this.#invocationDispatch.wake();
      yield* this.#commandOperationQueue.wake();
    });
  }

  /** Acknowledge each Node position after the complete batch has committed. */
  async admitFromAggregateNode(props: {
    commands: readonly (typeof AggregateNodePushSchema.Type)[];
  }) {
    return runWorkerPromise(
      Effect.gen({ self: this }, function* () {
        const { commands } = yield* Schema.decodeUnknownEffect(
          Schema.Struct({
            commands: Schema.Array(Schema.Unknown),
          }),
        )(props).pipe(
          mapParseError({
            code: 'aggregate-chain-command-invalid',
            prefix: 'Invalid aggregate input',
          }),
        );
        yield* this.#finalizeCommandOutbox.producerLease;
        return yield* admitFromAggregateNode({
          commands,
          db: this.db,
          key: this.key,
          admission: this.#releaseWork.admission,
        }).pipe(
          Effect.ensuring(this.#finalizeCommandOutbox.wake().pipe(Effect.exit)),
        );
      }).pipe(Effect.scoped, effect => makeWorkerRpcEnvelope(effect)),
    );
  }

  /** Establish or verify the authenticated Node's producer binding. */
  async registerNode(props: {
    nodeId: string;
    aggregateVersion: number;
    sessionName: string;
    actorName: string;
    actorVersion: number;
    claims: Readonly<Record<string, unknown>>;
    create: boolean;
  }) {
    return runWorkerPromise(
      Effect.gen({ self: this }, function* () {
        const registration = yield* Schema.decodeUnknownEffect(
          Schema.Struct({
            nodeId: Schema.NonEmptyString,
            aggregateVersion: VersionSchema,
            sessionName: Schema.NonEmptyString,
            actorName: Schema.NonEmptyString,
            actorVersion: VersionSchema,
            claims: Schema.Record(Schema.String, Schema.Unknown),
            create: Schema.Boolean,
          }),
        )(props, { onExcessProperty: 'error' });
        return yield* registerAggregateNodeTx(this.db, registration);
      }).pipe(effect => makeWorkerRpcEnvelope(effect)),
    );
  }

  #isThisAggregate(instance: { aggregateName: string; aggregateId: string }) {
    return (
      instance.aggregateName === this.key.aggregateName &&
      instance.aggregateId === this.key.aggregateId
    );
  }

  #validateFreshCommand(command: typeof AggregateAdmissionInputSchema.Type) {
    return this.#releaseWork
      .admission(command.aggregateVersion)
      .pipe(Effect.andThen(validateReleaseAdmission(command)));
  }

  #validateUnrecordedCommand(
    source: string,
    delivery: {
      source: { systemId: string };
      position: typeof deliveryPositionSchema.Type;
      command: typeof DirectSystemAggregateCommandSchema.Type;
    },
  ) {
    const { command, position } = delivery;
    if (delivery.source.systemId !== this.key.systemId) {
      return Effect.fail(
        makeZerospinError('aggregate-producer-binding-invalid'),
      );
    }
    const recorded = () =>
      readRecordedAggregateCommandAdmission(this.db, source, position) !==
      undefined;
    if (recorded()) return Effect.succeed(undefined);
    if (!this.#isThisAggregate(command)) {
      return Effect.fail(makeZerospinError('aggregate-command-owner-mismatch'));
    }
    return this.#validateFreshCommand(command).pipe(
      Effect.catch(error =>
        recorded() ? Effect.succeed(undefined) : Effect.fail(error),
      ),
    );
  }

  async admitFromAggregateChain(props: {
    source: { systemId: string; aggregateName: string; aggregateId: string };
    position: { sourceIndex: number; operationIndex: number };
    command: typeof DirectSystemAggregateCommandSchema.Type;
  }) {
    return runWorkerPromise(
      Effect.gen({ self: this }, function* () {
        const decoded = yield* Schema.decodeUnknownEffect(
          Schema.Struct({
            source: aggregateCommandProducer.schema,
            position: deliveryPositionSchema,
            command: DirectSystemAggregateCommandSchema,
          }),
        )(props, { onExcessProperty: 'error' });
        yield* this.#finalizeCommandOutbox.producerLease;
        const source = aggregateCommandProducer.address(decoded.source);
        const registered = yield* this.#validateUnrecordedCommand(
          source,
          decoded,
        );
        return yield* admitRecordedAggregateCommand(
          this.db,
          {
            ...decoded,
            source,
            key: this.key,
          },
          registered,
        ).pipe(
          Effect.provideService(AggregateVersionChains, {
            getRepo: getAggregateVersionChain,
          }),
          Effect.ensuring(this.#finalizeCommandOutbox.wake().pipe(Effect.exit)),
        );
      }).pipe(Effect.scoped, effect => makeWorkerRpcEnvelope(effect)),
    );
  }

  async admitFromServiceChain(props: {
    source: { systemId: string; serviceName: string };
    position: { sourceIndex: number; operationIndex: number };
    command: typeof DirectSystemAggregateCommandSchema.Type;
  }) {
    return runWorkerPromise(
      Effect.gen({ self: this }, function* () {
        const decoded = yield* Schema.decodeUnknownEffect(
          Schema.Struct({
            source: serviceCommandProducer.schema,
            position: deliveryPositionSchema,
            command: DirectSystemAggregateCommandSchema,
          }),
        )(props, { onExcessProperty: 'error' });
        yield* this.#finalizeCommandOutbox.producerLease;
        const source = serviceCommandProducer.address(decoded.source);
        const registered = yield* this.#validateUnrecordedCommand(
          source,
          decoded,
        );
        return yield* admitRecordedAggregateCommand(
          this.db,
          {
            ...decoded,
            source,
            key: this.key,
          },
          registered,
        ).pipe(
          Effect.provideService(AggregateVersionChains, {
            getRepo: getAggregateVersionChain,
          }),
          Effect.ensuring(this.#finalizeCommandOutbox.wake().pipe(Effect.exit)),
        );
      }).pipe(Effect.scoped, effect => makeWorkerRpcEnvelope(effect)),
    );
  }

  activateAgentVersion(props: IAgentNodeVersion) {
    return runWorkerPromise(
      Schema.decodeUnknownEffect(AgentNodeVersionSchema)(props, {
        onExcessProperty: 'error',
      }).pipe(
        mapParseError({
          code: 'agent-node-producer-version-invalid',
          prefix: 'Invalid Agent Node producer version',
        }),
        Effect.flatMap(({ agentName, agentVersion }) =>
          transitionAgentNodeProducerTx(
            this.db,
            { agentName, agentVersion },
            'activate',
          ),
        ),
        makeWorkerRpcEnvelope,
      ),
    );
  }

  retireAgentVersion(props: IAgentNodeVersion) {
    return runWorkerPromise(
      Schema.decodeUnknownEffect(AgentNodeVersionSchema)(props, {
        onExcessProperty: 'error',
      }).pipe(
        mapParseError({
          code: 'agent-node-producer-version-invalid',
          prefix: 'Invalid Agent Node producer version',
        }),
        Effect.flatMap(({ agentName, agentVersion }) =>
          transitionAgentNodeProducerTx(
            this.db,
            { agentName, agentVersion },
            'retire',
          ),
        ),
        makeWorkerRpcEnvelope,
      ),
    );
  }

  async admitFromAggregateAgentNode(props: {
    source: {
      systemId: string;
      aggregateName: string;
      aggregateId: string;
      agentName: string;
    };
    pushIndex: number;
    command: typeof AgentAggregateSubmissionSchema.Type;
  }) {
    return runWorkerPromise(
      Effect.gen({ self: this }, function* () {
        const decoded = yield* Schema.decodeUnknownEffect(
          Schema.Struct({
            source: Schema.Struct({
              systemId: Schema.NonEmptyString,
              aggregateName: Schema.NonEmptyString,
              aggregateId: Schema.NonEmptyString,
              agentName: Schema.NonEmptyString,
            }),
            pushIndex: Schema.Number.check(
              Schema.isInt(),
              Schema.isBetween({
                minimum: 1,
                maximum: Number.MAX_SAFE_INTEGER,
              }),
            ),
            command: AgentAggregateSubmissionSchema,
          }),
        )(props, { onExcessProperty: 'error' });
        const { source, command } = decoded;
        if (!matchesAggregateAgentProducer(this.key, source, command)) {
          return yield* makeZerospinError('aggregate-producer-binding-invalid');
        }
        yield* this.#finalizeCommandOutbox.producerLease;
        const readPosition = () =>
          readActiveProducerPosition(
            this.db,
            source.agentName,
            command.agentVersion,
          );
        const lastPushIndex = yield* readPosition();
        if (decoded.pushIndex > lastPushIndex + 1) {
          return yield* makeZerospinError(
            'aggregate-agent-producer-index-invalid',
          );
        }
        const registered =
          decoded.pushIndex > lastPushIndex
            ? yield* this.#validateFreshCommand({
                ...command,
                pushIndex: decoded.pushIndex,
              }).pipe(
                Effect.catch(error =>
                  readPosition().pipe(
                    Effect.flatMap(position =>
                      decoded.pushIndex <= position
                        ? Effect.succeed(undefined)
                        : Effect.fail(error),
                    ),
                  ),
                ),
              )
            : undefined;
        return yield* admitAggregateAgentCommandTx(
          this.db,
          {
            ...decoded,
            key: this.key,
          },
          registered,
        ).pipe(
          Effect.ensuring(this.#finalizeCommandOutbox.wake().pipe(Effect.exit)),
        );
      }).pipe(Effect.scoped, effect => makeWorkerRpcEnvelope(effect)),
    );
  }

  /** Allocate one fresh System invocation under the original-delivery lease. */
  async admitDirectSystemCommand(props: {
    command: typeof DirectSystemAggregateCommandSchema.Type;
  }) {
    return runWorkerPromise(
      this.#admitDirectSystemCommand(props.command).pipe(effect =>
        makeWorkerRpcEnvelope(effect),
      ),
    );
  }

  async admitExternalContinuation(
    submission: IAggregateExternalContinuation,
  ): Promise<IRpcEnvelope<{ aggregateIndex: number }, IZerospinErrorJson>> {
    return runWorkerPromise(
      admitExternalContinuation({
        db: this.db,
        key: this.key,
        submission,
        producerLease: this.#finalizeCommandOutbox.producerLease.pipe(
          Effect.andThen(() =>
            this.#releaseWork.admission(submission.command.aggregateVersion),
          ),
        ),
        wake: () => this.#finalizeCommandOutbox.wake(),
        readPage: page => this.#readReplayPage(page),
      }).pipe(Effect.scoped, effect => makeWorkerRpcEnvelope(effect)),
    );
  }

  #readReplayPage(page: { afterIndex: number; maxIndex?: number }) {
    return readReplayPage(this.db, page, this.key).pipe(
      Effect.provideService(AggregateVersionChains, {
        getRepo: getAggregateVersionChain,
      }),
    );
  }

  /** The administrative caller drives the admitted command and its external continuations. */
  async executeDirectSystemCommand(props: {
    command: typeof DirectSystemAggregateCommandSchema.Type;
    callerLifetime?: ReadableStream<Uint8Array>;
  }) {
    return runWorkerPromise(
      executeDirectSystemCommand({
        admission: this.#admitDirectSystemCommand(props.command),
        callerLifetime: props.callerLifetime,
        db: this.db,
        key: this.key,
        finalizeCommandOutbox: this.#finalizeCommandOutbox,
        readPage: page => this.#readReplayPage(page),
      }).pipe(effect => makeWorkerRpcEnvelope(effect)),
    );
  }

  #admitDirectSystemCommand(
    input: typeof DirectSystemAggregateCommandSchema.Type,
  ) {
    return Effect.gen({ self: this }, function* () {
      yield* this.#finalizeCommandOutbox.producerLease;
      const command = yield* Schema.decodeUnknownEffect(
        DirectSystemAggregateCommandSchema,
      )(input, { onExcessProperty: 'error' }).pipe(
        mapParseError({
          code: 'system-command-input-invalid',
          prefix: 'Invalid direct System input',
        }),
      );
      if (!this.#isThisAggregate(command)) {
        return yield* makeZerospinError('aggregate-command-scope-mismatch');
      }
      const systemSpec = yield* this.#validateFreshCommand(command);
      return yield* admitDirectSystemAggregateCommandTx(this.db, {
        command,
        key: this.key,
        systemSpec,
      }).pipe(
        Effect.ensuring(this.#finalizeCommandOutbox.wake().pipe(Effect.exit)),
      );
    }).pipe(Effect.scoped);
  }
}
