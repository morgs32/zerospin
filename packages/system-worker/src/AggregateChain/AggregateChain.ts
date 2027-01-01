import { AggregateActorFactsSchema } from '@zerospin/core/aggregateSession/sessionIdentityBindings';
import {
  AgentAggregateSubmissionSchema,
  AggregateInitializationInputSchema,
  CommandScheduleSchema,
  DirectAggregateCommandSchema,
  RecordedAggregateInputSchema,
  ScheduledAggregateAdmissionSchema,
  type AggregateNodePushSchema,
} from '@zerospin/core/contracts/CommandSchema';
import type { IEvaluatedAggregateCommand } from '@zerospin/core/contracts/evaluatedAggregateCommand';
import { VersionSchema } from '@zerospin/core/declaration/VersionSchema';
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
import * as Effect from 'effect/Effect';
import * as Exit from 'effect/Exit';
import * as Schema from 'effect/Schema';
import * as Semaphore from 'effect/Semaphore';
import { isEqual } from 'es-toolkit';

import { restoreHistoryOutcomeRow } from '../actorCommandHistory/historyOutcomeRow.js';
import { registerHistoryDelivery } from '../actorCommandHistory/registerHistoryDelivery.js';
import { readActiveProducerPosition } from '../agentNodeProducer/agentNodeProducerPosition.js';
import {
  AgentNodeVersionSchema,
  type IAgentNodeVersion,
} from '../agentNodeProducer/AgentNodeVersionSchema.js';
import { transitionAgentNodeProducerTx } from '../agentNodeProducer/transitionAgentNodeProducerTx.js';
import { getAggregateActorChain } from '../AggregateActorChain/getAggregateActorChain.js';
import type { IAggregateReplayAdapterRequest } from '../aggregateReplayAdapter/AggregateReplayAdapterRequestSchema.js';
import {
  dispatchAggregateReplayAdapter,
  type ICallAggregateReplaySourceAdapter,
} from '../aggregateReplayAdapter/dispatchAggregateReplayAdapter.js';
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
  readRecordedAdmissionEvidence,
  readRecordedPosition,
  serviceCommandProducer,
} from '../commandOperations/recordedCommandProducer.js';
import { readSelectionAssignments } from '../commandOperations/selectionAssignments.js';
import {
  ServiceSelectionAssignmentsSchema,
  ServiceSelectionBatchSchema,
} from '../commandOperations/selectionDelivery.js';
import { restoreSettlementRow } from '../commandOperations/settlementStorage.js';
import { readScheduledCommandAdmission } from '../commandSchedule/scheduledCommandAdmissions.js';
import { AggregateExternalContinuationSchema } from '../externalOperations/invocationStorage.js';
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
import { serviceSelectionWhere } from '../makeSelectionFanoutQueue/selectionBindingColumns.js';
import { getEmittingSystemSpec } from '../ownerOperations/getEmittingSystemSpec.js';
import { ownerReleaseFetch } from '../ownerOperations/ownerReleaseFetch.js';
import { getAggregateVersionChain } from '../ownerOperations/releaseRepoNamespaces.js';
import {
  validateReleaseAdmission,
  type AggregateAdmissionInputSchema,
} from '../ownerOperations/validateReleaseAdmission.js';
import { readPublishedPush } from '../readPublishedPush.js';
import { AggregateVersionChains } from '../repoServices/AggregateVersionChains.js';
import { resourcePageRequest } from '../resourceBranch/readResourceChangePage.js';
import type {
  IBranchScheduleRead,
  IResourceBranchCursor,
  IResourceBranchPage,
} from '../resourceBranch/resourceBranch.js';
import '../SystemRepo/registerRepo/systemRepoNamespaces.js';
import {
  makeWorkerRpcEnvelope,
  runWorkerInvocation,
} from '../runWorkerInvocation/runWorkerInvocation.js';
import { commitScheduledAdmission } from '../SystemRepo/commitScheduledAdmission/commitScheduledAdmission.js';
import {
  makeChainReleaseWork,
  type IChainWorkStep,
} from '../SystemRepo/releaseUse/makeChainReleaseWork.js';
import {
  frameworkWorkerRuntime,
  readExecutingSystemSpec,
  runWorkerPromise,
} from '../workerConfiguration/workerConfiguration.js';

import { acknowledgeAggregateBranch } from './acknowledgeAggregateBranch/acknowledgeAggregateBranch.js';
import {
  admitAggregateAgentCommandTx,
  matchesAggregateAgentProducer,
} from './admitAggregateAgentCommandTx.js';
import {
  admitCommandContinuation,
  readPendingCommandDelivery,
  readVerifiedCommandDelivery,
} from './admitCommandContinuation.js';
import { admitDirectAggregateCommandTx } from './admitDirectAggregateCommandTx.js';
import {
  admitExternalContinuation,
  type IAggregateExternalContinuation,
} from './admitExternalContinuation.js';
import { admitFromAggregateNode } from './admitFromAggregateNode/admitFromAggregateNode.js';
import { validateAggregateSubmission } from './admitFromAggregateNode/validateAggregateSubmission.js';
import { admitRecordedAggregateCommand } from './admitRecordedAggregateCommand.js';
import { admitScheduledAggregateCommandTx } from './admitScheduledAggregateCommandTx.js';
import {
  admitServiceSelectionBatch,
  requireServiceSelection,
} from './admitServiceSelection.js';
import { aggregateChainDbConfig } from './aggregateChainDbConfig.js';
import { aggregateChainMigratableDORepoConfig } from './aggregateChainMigratableDORepoConfig.js';
import { compactAggregateHistory } from './compactAggregateHistory.js';
import { pendingAggregateBranches } from './enrollAggregateRelease.js';
import { enrollAggregateReleases } from './enrollAggregateReleases/enrollAggregateReleases.js';
import { executeCommand } from './executeCommand/executeCommand.js';
import { executeCommandsThrough } from './executeCommandsThrough/executeCommandsThrough.js';
import { executeDirectCommand } from './executeDirectCommand/executeDirectCommand.js';
import { initializeAgentRepos } from './initializeAgentRepos.js';
import { inspectAggregateReleaseWork } from './inspectAggregateReleaseWork.js';
import { readAdmittedAggregateCommand } from './readAdmittedAggregateCommand.js';
import { readAggregateBranchPage } from './readAggregateBranchPage/readAggregateBranchPage.js';
import { readAggregateCommand } from './readAggregateCommand.js';
import { readAggregateEnrollment } from './readAggregateEnrollment.js';
import { readAggregatePredecessor } from './readAggregatePredecessor.js';
import { readDeliverableAggregateCommand } from './readDeliverableAggregateCommand.js';
import { readReplayPage } from './readReplayPage.js';
import { recordOriginalCommandOutcomeTx } from './recordOriginalCommandOutcomeTx.js';
import type { IAggregateNodeRegistration } from './registerAggregateNodeTx.js';
import { registerNode } from './registerNode/registerNode.js';
import { requireSessionAccess } from './requireSessionAccess.js';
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
  readonly #scheduledAdmission = Semaphore.makeUnsafe(1);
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

  async inspectReleaseWork(
    version: number,
    registrationId: string,
  ): Promise<
    IRpcEnvelope<
      { durableObjectId: string; work: readonly IChainWorkStep[] },
      IZerospinErrorJson
    >
  > {
    await this.activate();
    return runWorkerPromise(
      this.#releaseWork
        .inspect(version, registrationId)
        .pipe(makeWorkerRpcEnvelope),
    );
  }

  constructor(ctx: DurableObjectState, workerEnv: Cloudflare.Env) {
    super(ctx, workerEnv);
    registerHistoryDelivery({
      db: this.db,
      table: this.schema.actorCommandOutbox,
      recoveryRegistry: this.recoveryRegistry,
      decodeRow: input =>
        restoreHistoryOutcomeRow(
          Schema.decodeUnknownSync(
            aggregateChainDbConfig.tables.actorCommandOutbox.codec,
          )(input),
        ),
      append: ({ identity, command }) =>
        Effect.gen({ self: this }, function* () {
          const sourceKey = {
            ...this.key,
            actorName: command.actorName,
            identity,
          };
          const destination = yield* getAggregateActorChain({
            key: sourceKey,
          });
          yield* Effect.promise(() =>
            destination.appendOriginalCommand({ sourceKey, command }),
          ).pipe(Effect.flatMap(readRpcEnvelope));
        }),
    });
    this.recoveryRegistry.register(
      'commandOperationOutbox',
      this.#commandOperationQueue.deliver,
      this.#commandOperationQueue.pending,
    );
    this.recoveryRegistry.register(
      'externalInvocationDispatch',
      this.#invocationDispatch.deliver,
      this.#invocationDispatch.pending,
    );
    this.recoveryRegistry.register(
      'initializeAggregateBranches',
      this.#initializeBranches,
      () => !!pendingAggregateBranches(this.db).get(),
    );
    this.recoveryRegistry.register(
      'initializeAgentRepos',
      this.#initializeAgentRepos,
      () => !this.#scheduledAgentsInitialized,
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

  readonly #initializeAgentRepos = Effect.gen({ self: this }, function* () {
    yield* initializeAgentRepos({ key: this.key, db: this.db });
    this.#scheduledAgentsInitialized = true;
  });

  readonly #listedReleases: { aggregateVersion: number }[] = [];

  get #replayAggregateVersions() {
    return this.#listedReleases.map(release => release.aggregateVersion);
  }

  /**
   * Deliver finalized input to listed AggregateVersionRepos after each
   * release’s initialization prefix. Branches finish importing before
   * live delivery. Acknowledgement requires durable publication.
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
    activate: this.activate,
    managedRuntime: frameworkWorkerRuntime,
    runInvocation: runWorkerInvocation,
    background: promise => this.ctx.waitUntil(promise),
    encodeRpcOutcome: makeWorkerRpcEnvelope,
    concurrency: 100,
    name: 'replayCommandsFanout',
    recoveryRegistry: this.recoveryRegistry,
    db: this.db,
    readTip: () =>
      this.db.select().from(this.schema.commandProgress).get()
        ?.finalizedThroughIndex ?? 0,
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
  async readReplayPage(page: { afterIndex: number; maxIndex?: number }) {
    return this.#replayCommandsFanout.getPage(page);
  }

  async subscribeReplay(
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
    void this.activate();
    return this.#replayCommandsFanout;
  }

  // Keep the admitted row until recordOriginalCommandOutcomeTx stores its
  // outcome. Advancing on dispatch would expose unfinished inputs to replay.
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
      hasPending: throughIndex =>
        readDeliverableAggregateCommand(this.db, throughIndex) !== undefined,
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
        if (
          rows.length !== 1 ||
          command === undefined ||
          command.origin === 'subscription'
        ) {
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
  });

  get finalizeCommandOutbox(): IWorkerOutboxQueue<
    'finalizeCommandOutbox',
    IAdmittedAggregateCommand,
    readonly IEvaluatedAggregateCommand[],
    IZerospinError | IZerospinErrorJson
  > {
    void this.activate();
    return this.#finalizeCommandOutbox;
  }

  readonly #commandOperationQueue = makeCommandDeliveryQueue({
    background: effect =>
      this.ctx.waitUntil(
        runWorkerPromise(runWorkerInvocation(effect)).catch(() => undefined),
      ),
    db: this.db,
    source: this.key,
    verify: (db, delivery) =>
      readVerifiedCommandDelivery({ db, delivery }).pipe(Effect.map(Boolean)),
    admit: delivery =>
      admitRecordedCommandFromAggregateChain({ source: this.key, delivery }),
    commitWithRecovery: this.repoAlarms.commitWithRecovery,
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
        const { aggregateIndex: sourceIndex, ...delivery } = Effect.runSync(
          aggregateChainDbConfig.tables.commandOperationOutbox
            .decodeRow(row)
            .pipe(Effect.flatMap(restoreSettlementRow)),
        );
        return {
          ...delivery,
          sourceIndex,
        };
      });
    },
    emittingRelease: delivery => ({
      aggregateName: this.key.aggregateName,
      aggregateVersion: delivery.aggregateVersion,
    }),
    acknowledge: (delivery, continuation) =>
      Effect.gen({ self: this }, function* () {
        const binding = delivery.command.continuation;
        if (binding !== undefined) {
          // The outbox verified its frozen operation before acknowledging it.
          yield* this.#releaseWork.drain(binding.ownerVersion);
        }
        yield* admitCommandContinuation(this.db, {
          delivery,
          continuation,
          key: {
            aggregateName: this.key.aggregateName,
            aggregateId: this.key.aggregateId,
          },
          commitWithRecovery: this.repoAlarms.commitWithRecovery,
        });
      }).pipe(Effect.scoped),
  });

  readonly #invocationDispatch = makeInvocationDispatch({
    db: this.db,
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
        yield* Effect.promise(this.activate);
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
      readAggregatePredecessor({
        db: this.db,
        aggregateName: this.key.aggregateName,
        input: props,
        recoveryRegistry: this.recoveryRegistry,
        activate: this.activate,
      }).pipe(makeWorkerRpcEnvelope),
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
        yield* Effect.promise(this.activate);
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
    schedule?: IBranchScheduleRead;
  }): Promise<IRpcEnvelope<IResourceBranchPage, IZerospinErrorJson>> {
    return runWorkerPromise(
      Effect.gen({ self: this }, function* () {
        const { aggregateVersion, cursor, schedule } =
          yield* Schema.decodeUnknownEffect(
            Schema.Struct({
              aggregateVersion: VersionSchema,
              cursor: resourcePageRequest.fields.cursor,
              schedule: resourcePageRequest.fields.schedule,
            }),
          )(props).pipe(
            mapParseError({
              code: 'aggregate-branch-cursor-invalid',
              prefix: 'Invalid Aggregate branch page request',
            }),
          );
        yield* Effect.promise(this.activate);
        return yield* readAggregateBranchPage({
          recoveryRegistry: this.recoveryRegistry,
          aggregateVersion,
          cursor,
          schedule,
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
        yield* Effect.promise(this.activate);
        return yield* acknowledgeAggregateBranch({
          aggregateVersion,
          caughtUpThrough,
          db: this.db,
          listedAggregateVersions: () => this.#replayAggregateVersions,
        }).pipe(this.repoAlarms.commitWithRecovery);
      }).pipe(makeWorkerRpcEnvelope),
    );
  }

  /*
   * AggregateChain prepares the named predecessor’s history for a rebuild.
   * The child must consume exactly the prefix reserved at enrollment.
   *
   * 1. Finalize admitted originals through the recorded position.
   * 2. Check the predecessor’s published head.
   * 3. Ask the predecessor to publish any missing prefix.
   */
  async catchupAggregatePredecessor(props: {
    aggregateVersion: number;
  }): Promise<IRpcEnvelope<void, IZerospinErrorJson>> {
    return runWorkerPromise(
      Effect.gen({ self: this }, function* () {
        // 1 — The watermark can include commands still awaiting execution. A
        // later admission cannot extend this bounded wait.
        const point = yield* readAggregatePredecessor({
          db: this.db,
          aggregateName: this.key.aggregateName,
          input: props,
          recoveryRegistry: this.recoveryRegistry,
          activate: this.activate,
        });
        if (point.aggregateIndex === 0) return;
        yield* executeCommandsThrough({
          db: this.db,
          aggregateIndex: point.aggregateIndex,
          finalizeCommandOutbox: this.#finalizeCommandOutbox,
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

        // 2 — A head-only read can satisfy a retry without activating the
        // predecessor or requesting another page of resources.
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

        // 3 — A cold activation may fail after publishing enough for this child.
        // Check coverage again before propagating its later failure.
        const catchup = yield* getAggregateVersionRepo({ key }).pipe(
          Effect.flatMap(repo =>
            Effect.promise(() => repo.catchupCommands(point.aggregateIndex)),
          ),
          Effect.flatMap(readRpcEnvelope),
          Effect.exit,
        );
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
          Effect.promise(this.activate).pipe(
            Effect.andThen(() =>
              this.#readReplayPage({
                afterIndex: aggregateIndex - 1,
                maxIndex: aggregateIndex,
              }),
            ),
            Effect.map(page => page.rows[0]?.row ?? null),
          ),
        callSourceAdapter: this.callAggregateReplaySourceAdapter,
      }).pipe(makeWorkerRpcEnvelope),
    );
  }

  /** Execute through this admitted position and return its original evaluation. */
  async executeCommand(props: {
    aggregateIndex: number;
  }): Promise<IRpcEnvelope<IEvaluatedAggregateCommand, IZerospinErrorJson>> {
    return runWorkerPromise(
      Effect.gen({ self: this }, function* () {
        const { aggregateIndex } = yield* Schema.decodeUnknownEffect(
          Schema.Struct({
            aggregateIndex: Schema.Number.check(
              Schema.isInt(),
              Schema.isBetween({
                minimum: 1,
                maximum: Number.MAX_SAFE_INTEGER,
              }),
            ),
          }),
        )(props, { onExcessProperty: 'error' }).pipe(
          mapParseError({
            code: 'aggregate-execution-index-invalid',
            prefix: 'Invalid Aggregate command position',
          }),
        );
        yield* Effect.promise(this.activate);
        return yield* executeCommand({
          db: this.db,
          key: this.key,
          aggregateIndex,
          finalizeCommandOutbox: this.#finalizeCommandOutbox,
        });
      }).pipe(
        Effect.provideService(AggregateVersionChains, {
          getRepo: getAggregateVersionChain,
        }),
        effect => makeWorkerRpcEnvelope(effect),
      ),
    );
  }

  /** Capture admission once and request original progress through that bounded position. */
  async executeCommandsThrough(
    aggregateIndex?: number,
  ): Promise<IRpcEnvelope<void, IZerospinErrorJson>> {
    return runWorkerPromise(
      Effect.gen({ self: this }, function* () {
        if (
          aggregateIndex !== undefined &&
          (!Number.isSafeInteger(aggregateIndex) || aggregateIndex < 0)
        ) {
          return yield* makeZerospinError('aggregate-execution-index-invalid');
        }
        yield* Effect.promise(this.activate);
        return yield* executeCommandsThrough({
          db: this.db,
          aggregateIndex,
          finalizeCommandOutbox: this.#finalizeCommandOutbox,
        });
      }).pipe(effect => makeWorkerRpcEnvelope(effect)),
    );
  }

  readonly #enrollReleases = enrollAggregateReleases({
    db: this.db,
    key: this.key,
    recoveryRegistry: this.recoveryRegistry,
    listedReleases: this.#listedReleases,
    enrollment: {},
  });

  /** Refresh both replay fanout and compaction before opening a newly registered release. */
  async enrollAggregateReleases() {
    await this.activate();
    return runWorkerPromise(this.#enrollReleases.pipe(makeWorkerRpcEnvelope));
  }

  /** Register Aggregate membership, enroll authored releases and retain recovery before admitting events. */
  override onRepoStartup() {
    return Effect.gen({ self: this }, function* () {
      const systemRepo = this.env.SYSTEM_REPO.getByName('system');
      yield* Effect.promise(() =>
        systemRepo.registerAggregate({
          aggregateName: this.key.aggregateName,
          aggregateId: this.key.aggregateId,
        }),
      ).pipe(Effect.flatMap(readRpcEnvelope));
      yield* this.#enrollReleases;
    });
  }

  /** Acknowledge each Node position after the complete batch has committed. */
  async admitFromAggregateNode(props: {
    commands: readonly (typeof AggregateNodePushSchema.Type)[];
  }) {
    return runWorkerPromise(
      Effect.gen({ self: this }, function* () {
        const { commands: submittedCommands } =
          yield* Schema.decodeUnknownEffect(
            Schema.Struct({
              commands: Schema.Array(Schema.Unknown),
            }),
          )(props, { onExcessProperty: 'error' }).pipe(
            mapParseError({
              code: 'aggregate-chain-command-invalid',
              prefix: 'Invalid aggregate input',
            }),
          );
        if (submittedCommands.length > 64) {
          return yield* makeZerospinError(
            'aggregate-admission-batch-too-large',
          );
        }
        const commands = yield* validateAggregateSubmission(
          submittedCommands,
          this.key,
        );
        yield* Effect.promise(this.activate);
        return yield* admitFromAggregateNode({
          commands,
          db: this.db,
          key: this.key,
          admission: this.#releaseWork.admission,
          commitWithRecovery: this.repoAlarms.commitWithRecovery,
        });
      }).pipe(
        Effect.provideService(AggregateVersionChains, {
          getRepo: getAggregateVersionChain,
        }),
        Effect.scoped,
        effect => makeWorkerRpcEnvelope(effect),
      ),
    );
  }

  /** Establish or verify the authenticated Node's producer binding. */
  async registerNode(props: IAggregateNodeRegistration) {
    return runWorkerPromise(
      Effect.gen({ self: this }, function* () {
        const registration = yield* Schema.decodeUnknownEffect(
          Schema.Struct({
            nodeId: Schema.NonEmptyString,
            aggregateVersion: VersionSchema,
            sessionName: Schema.NonEmptyString,
            actorName: Schema.NonEmptyString,
            actorVersion: VersionSchema,
            claims: AggregateActorFactsSchema,
            create: Schema.Boolean,
          }) satisfies Schema.Schema<IAggregateNodeRegistration>,
        )(props, { onExcessProperty: 'error' }).pipe(
          mapParseError({
            code: 'aggregate-node-registration-invalid',
            prefix: 'Invalid Aggregate Node registration',
          }),
        );
        yield* Effect.promise(this.activate);
        return yield* registerNode({
          db: this.db,
          key: this.key,
          registration,
        });
      }).pipe(effect => makeWorkerRpcEnvelope(effect)),
    );
  }

  #isThisAggregate(instance: { aggregateName: string; aggregateId: string }) {
    return (
      instance.aggregateName === this.key.aggregateName &&
      instance.aggregateId === this.key.aggregateId
    );
  }

  /** Prove the exact earlier same-release operation at its source Chain. */
  async inspectAggregateRetirementDrain(input: {
    position: typeof deliveryPositionSchema.Type;
    command: typeof RecordedAggregateInputSchema.Type;
  }) {
    return runWorkerPromise(
      Effect.gen({ self: this }, function* () {
        const props = yield* Schema.decodeUnknownEffect(
          Schema.Struct({
            position: deliveryPositionSchema,
            command: RecordedAggregateInputSchema,
          }),
        )(input, { onExcessProperty: 'error' }).pipe(
          mapParseError({
            code: 'aggregate-producer-binding-invalid',
            prefix: 'Invalid recorded Aggregate drain',
          }),
        );
        yield* Effect.promise(this.activate);
        return yield* this.#verifyAggregateRetirementDrain(props);
      }).pipe(makeWorkerRpcEnvelope),
    );
  }

  readonly #verifyAggregateRetirementDrain = Effect.fn(
    'AggregateChain.verifyAggregateRetirementDrain',
  )(
    function* (
      this: AggregateChain,
      props: {
        position: typeof deliveryPositionSchema.Type;
        command: typeof RecordedAggregateInputSchema.Type;
      },
    ) {
      const { position, command } = props;
      if (command.aggregateName !== this.key.aggregateName) return false;
      const record = yield* readPendingCommandDelivery({
        db: this.db,
        position,
      });
      return (
        record !== undefined &&
        record.pending.aggregateVersion === command.aggregateVersion &&
        record.pending.finalizedAt === null &&
        record.observed.command.type === 'aggregate' &&
        isEqual(record.observed.command.command, command)
      );
    }.bind(this),
  );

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
      command: typeof RecordedAggregateInputSchema.Type;
    },
    aggregateSource?: typeof aggregateCommandProducer.schema.Type,
  ) {
    const { command, position } = delivery;
    if (delivery.source.systemId !== this.key.systemId) {
      return Effect.fail(
        makeZerospinError('aggregate-producer-binding-invalid'),
      );
    }
    return Effect.gen({ self: this }, function* () {
      yield* Effect.promise(this.activate);
      const hasPriorPosition = () =>
        readRecordedPosition(this.db, source, position) !== undefined;
      if (hasPriorPosition()) return undefined;
      if (!this.#isThisAggregate(command)) {
        return yield* makeZerospinError('aggregate-command-owner-mismatch');
      }
      return yield* readRecordedAdmissionEvidence({
        validate: this.#releaseWork.admission(command.aggregateVersion).pipe(
          Effect.catchIf(
            error =>
              error.code === 'owner-release-retired' &&
              aggregateSource?.aggregateName === this.key.aggregateName,
            error =>
              Effect.gen({ self: this }, function* () {
                if (!aggregateSource) return yield* Effect.fail(error);
                const request = { command, position };
                // Another instance of the same release can retain its own
                // pending operation. A same-instance delivery reads locally.
                const verified =
                  aggregateSource.aggregateId === this.key.aggregateId
                    ? yield* this.#verifyAggregateRetirementDrain(request)
                    : yield* AggregateChain.getRepo({
                        key: aggregateSource,
                      }).pipe(
                        Effect.flatMap(repo =>
                          Effect.promise(() =>
                            repo.inspectAggregateRetirementDrain(request),
                          ),
                        ),
                        Effect.flatMap(readRpcEnvelope),
                      );
                if (!verified) return yield* Effect.fail(error);
                yield* this.#releaseWork.drain(command.aggregateVersion);
              }),
          ),
          Effect.andThen(
            validateReleaseAdmission({
              ...command,
              origin: 'operation',
              source,
              ...position,
            }),
          ),
        ),
        readSpec: getEmittingSystemSpec({
          aggregateName: command.aggregateName,
          aggregateVersion: command.aggregateVersion,
        }),
      }).pipe(
        Effect.catch(error =>
          hasPriorPosition() ? Effect.succeed(undefined) : Effect.fail(error),
        ),
      );
    });
  }

  // Starting a cold AggregateChain registers the instance for selection delivery.
  // Verify the declaration first for both assignment reads and admission.
  #openServiceSelection(
    delivery:
      | typeof ServiceSelectionAssignmentsSchema.Type
      | typeof ServiceSelectionBatchSchema.Type,
  ) {
    return Effect.gen({ self: this }, function* () {
      const registered = yield* getEmittingSystemSpec({
        aggregateName: this.key.aggregateName,
        aggregateVersion: delivery.binding.aggregateVersion,
      });
      const binding = yield* requireServiceSelection({
        delivery:
          'inputs' in delivery
            ? {
                source: delivery.source,
                binding: delivery.binding,
                input: delivery.inputs[0]!,
              }
            : delivery,
        registered,
        key: this.key,
      });
      yield* Effect.promise(this.activate);
      return { binding, registered };
    });
  }

  async getServiceSelectionAssignments(
    props: typeof ServiceSelectionAssignmentsSchema.Type,
  ) {
    return runWorkerPromise(
      Effect.gen({ self: this }, function* () {
        const request = yield* Schema.decodeUnknownEffect(
          ServiceSelectionAssignmentsSchema,
        )(props, { onExcessProperty: 'error' }).pipe(
          mapParseError({
            code: 'selection-binding-invalid',
            prefix: 'Invalid Service selection assignment request',
          }),
        );
        const { binding } = yield* this.#openServiceSelection(request);
        return readSelectionAssignments({
          db: this.db,
          binding,
          through: request.through,
          streamWhere: serviceSelectionWhere,
        });
      }).pipe(effect => makeWorkerRpcEnvelope(effect)),
    );
  }

  async admitServiceSelection(props: typeof ServiceSelectionBatchSchema.Type) {
    return runWorkerPromise(
      Effect.gen({ self: this }, function* () {
        const delivery = yield* Schema.decodeUnknownEffect(
          ServiceSelectionBatchSchema,
        )(props, {
          onExcessProperty: 'error',
        }).pipe(
          mapParseError({
            code: 'selection-delivery-invalid',
            prefix: 'Invalid Service selection delivery',
          }),
        );
        const { registered } = yield* this.#openServiceSelection(delivery);
        // Selection delivery keeps its immutable binding even if that release
        // can no longer admit application work.
        return yield* admitServiceSelectionBatch({
          delivery,
          registered,
          key: this.key,
          db: this.db,
          commitWithRecovery: this.repoAlarms.commitWithRecovery,
        }).pipe(
          Effect.provideService(AggregateVersionChains, {
            getRepo: getAggregateVersionChain,
          }),
        );
      }).pipe(effect => makeWorkerRpcEnvelope(effect)),
    );
  }

  async admitFromAggregateChain(props: {
    source: { systemId: string; aggregateName: string; aggregateId: string };
    position: { sourceIndex: number; operationIndex: number };
    command: typeof RecordedAggregateInputSchema.Type;
  }) {
    return runWorkerPromise(
      Effect.gen({ self: this }, function* () {
        const decoded = yield* Schema.decodeUnknownEffect(
          Schema.Struct({
            source: aggregateCommandProducer.schema,
            position: deliveryPositionSchema,
            command: RecordedAggregateInputSchema,
          }),
        )(props, { onExcessProperty: 'error' }).pipe(
          mapParseError({
            code: 'aggregate-producer-binding-invalid',
            prefix: 'Invalid recorded Aggregate command delivery',
          }),
        );
        const source = aggregateCommandProducer.address(decoded.source);
        const evidence = yield* this.#validateUnrecordedCommand(
          source,
          decoded,
          decoded.source,
        );
        return yield* admitRecordedAggregateCommand(
          this.db,
          {
            ...decoded,
            source,
            key: this.key,
            commitWithRecovery: this.repoAlarms.commitWithRecovery,
          },
          evidence,
        ).pipe(
          Effect.provideService(AggregateVersionChains, {
            getRepo: getAggregateVersionChain,
          }),
        );
      }).pipe(Effect.scoped, effect => makeWorkerRpcEnvelope(effect)),
    );
  }

  async admitFromServiceChain(props: {
    source: { systemId: string; serviceName: string };
    position: { sourceIndex: number; operationIndex: number };
    command: typeof RecordedAggregateInputSchema.Type;
  }) {
    return runWorkerPromise(
      Effect.gen({ self: this }, function* () {
        const decoded = yield* Schema.decodeUnknownEffect(
          Schema.Struct({
            source: serviceCommandProducer.schema,
            position: deliveryPositionSchema,
            command: RecordedAggregateInputSchema,
          }),
        )(props, { onExcessProperty: 'error' }).pipe(
          mapParseError({
            code: 'aggregate-producer-binding-invalid',
            prefix: 'Invalid recorded Aggregate command delivery',
          }),
        );
        const source = serviceCommandProducer.address(decoded.source);
        const evidence = yield* this.#validateUnrecordedCommand(
          source,
          decoded,
        );
        return yield* admitRecordedAggregateCommand(
          this.db,
          {
            ...decoded,
            source,
            key: this.key,
            commitWithRecovery: this.repoAlarms.commitWithRecovery,
          },
          evidence,
        ).pipe(
          Effect.provideService(AggregateVersionChains, {
            getRepo: getAggregateVersionChain,
          }),
        );
      }).pipe(Effect.scoped, effect => makeWorkerRpcEnvelope(effect)),
    );
  }

  async activateAgentVersion(props: IAgentNodeVersion) {
    return runWorkerPromise(
      Schema.decodeUnknownEffect(AgentNodeVersionSchema)(props, {
        onExcessProperty: 'error',
      }).pipe(
        mapParseError({
          code: 'agent-node-producer-version-invalid',
          prefix: 'Invalid Agent producer version',
        }),
        Effect.tap(Effect.promise(this.activate)),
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

  async retireAgentVersion(props: IAgentNodeVersion) {
    return runWorkerPromise(
      Schema.decodeUnknownEffect(AgentNodeVersionSchema)(props, {
        onExcessProperty: 'error',
      }).pipe(
        mapParseError({
          code: 'agent-node-producer-version-invalid',
          prefix: 'Invalid Agent producer version',
        }),
        Effect.tap(Effect.promise(this.activate)),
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
            pushIndex: VersionSchema,
            command: AgentAggregateSubmissionSchema,
          }),
        )(props, { onExcessProperty: 'error' }).pipe(
          mapParseError({
            code: 'aggregate-producer-binding-invalid',
            prefix: 'Invalid Aggregate Agent push',
          }),
        );
        const { source, command } = decoded;
        if (!matchesAggregateAgentProducer(this.key, source, command)) {
          return yield* makeZerospinError('aggregate-producer-binding-invalid');
        }
        yield* Effect.promise(this.activate);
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
                origin: 'scheduled',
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
        const submission = { ...decoded, key: this.key };
        const result = yield* admitAggregateAgentCommandTx(
          this.db,
          submission,
          registered,
        ).pipe(
          this.repoAlarms.commitWithRecovery,
          Effect.catchTag('ReadPublishedAgentPush', () =>
            Effect.succeed(undefined),
          ),
        );
        if (result) return result;
        // Compaction raced admission. Recheck the active installation under
        // the transaction after retrieving the immutable published input.
        const published = yield* readPublishedPush({
          pushIndex: submission.pushIndex,
          compactedThroughIndex:
            this.db.select().from(this.schema.commandProgress).get()
              ?.compactedThroughIndex ?? 0,
          readPage: page => this.#readReplayPage(page),
          matches: row =>
            row.origin === 'scheduled' &&
            'agentName' in row &&
            row.agentName === command.agentName &&
            row.agentVersion === command.agentVersion &&
            row.pushIndex === submission.pushIndex,
        });
        return yield* admitAggregateAgentCommandTx(
          this.db,
          { ...submission, published },
          registered,
        ).pipe(
          this.repoAlarms.commitWithRecovery,
          Effect.catchTag('ReadPublishedAgentPush', () =>
            Effect.fail(makeZerospinError('node-admission-checkpoint-invalid')),
          ),
        );
      }).pipe(Effect.scoped, effect => makeWorkerRpcEnvelope(effect)),
    );
  }

  /** Arm recovery before appending the direct command. */
  async admitDirectCommand(props: {
    command: typeof DirectAggregateCommandSchema.Type;
  }) {
    return runWorkerPromise(
      this.#admitDirectCommand(props.command).pipe(effect =>
        makeWorkerRpcEnvelope(effect),
      ),
    );
  }

  async readScheduledCommandAdmission(
    input: typeof CommandScheduleSchema.Type,
  ) {
    return runWorkerPromise(
      Effect.gen({ self: this }, function* () {
        const occurrence = yield* Schema.decodeUnknownEffect(
          CommandScheduleSchema,
        )(input, { onExcessProperty: 'error' }).pipe(
          mapParseError({
            code: 'system-command-input-invalid',
            prefix: 'Invalid scheduled command occurrence',
          }),
        );
        yield* Effect.promise(this.activate);
        return readScheduledCommandAdmission(this.db, occurrence) ?? null;
      }).pipe(makeWorkerRpcEnvelope),
    );
  }

  async admitScheduledAggregateCommand(
    input: typeof ScheduledAggregateAdmissionSchema.Type,
  ): Promise<
    IRpcEnvelope<
      { id: `cmd_${string}`; aggregateIndex: number },
      IZerospinErrorJson
    >
  > {
    return runWorkerPromise(
      Effect.gen({ self: this }, function* () {
        const command = yield* Schema.decodeUnknownEffect(
          ScheduledAggregateAdmissionSchema,
        )(input, { onExcessProperty: 'error' }).pipe(
          mapParseError({
            code: 'system-command-input-invalid',
            prefix: 'Invalid scheduled command',
          }),
        );
        if (!this.#isThisAggregate(command)) {
          return yield* makeZerospinError('aggregate-command-scope-mismatch');
        }
        yield* Effect.promise(this.activate);
        const admitted = readScheduledCommandAdmission(
          this.db,
          command.schedule,
        );
        if (admitted) {
          return { id: admitted.id, aggregateIndex: admitted.ownerIndex };
        }

        yield* this.#validateFreshCommand(command);
        // Arm Chain recovery before the catalog fences the synchronous append.
        return yield* commitScheduledAdmission(
          {
            aggregateName: command.aggregateName,
            aggregateVersion: command.aggregateVersion,
          },
          registered =>
            admitScheduledAggregateCommandTx(this.db, command, registered),
        ).pipe(this.repoAlarms.commitWithRecovery);
      }).pipe(
        Effect.scoped,
        this.#scheduledAdmission.withPermits(1),
        makeWorkerRpcEnvelope,
      ),
    );
  }

  async admitExternalContinuation(
    input: IAggregateExternalContinuation,
  ): Promise<IRpcEnvelope<{ aggregateIndex: number }, IZerospinErrorJson>> {
    return runWorkerPromise(
      Effect.gen({ self: this }, function* () {
        const submission = yield* Schema.decodeUnknownEffect(
          Schema.toType(AggregateExternalContinuationSchema),
        )(input, { onExcessProperty: 'error' }).pipe(
          mapParseError({
            code: 'external-continuation-invalid',
            prefix: 'Invalid external continuation',
          }),
        );
        yield* Effect.promise(this.activate);
        return yield* admitExternalContinuation({
          db: this.db,
          key: this.key,
          submission,
          admission: this.#releaseWork.drain,
          readSubmission: (aggregateVersion, position) =>
            getAggregateVersionRepo({
              key: { ...this.key, aggregateVersion },
            }).pipe(
              Effect.flatMap(repo =>
                Effect.promise(() => repo.inspectInvocation(position)),
              ),
              Effect.flatMap(readRpcEnvelope),
              Effect.map(({ invocation }) => invocation?.submission ?? null),
            ),
          commitWithRecovery: this.repoAlarms.commitWithRecovery,
          readPage: page => this.#readReplayPage(page),
        });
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
  async executeDirectCommand(props: {
    command: typeof DirectAggregateCommandSchema.Type;
    callerLifetime?: ReadableStream<Uint8Array>;
  }) {
    return runWorkerPromise(
      executeDirectCommand({
        admission: this.#admitDirectCommand(props.command),
        callerLifetime: props.callerLifetime,
        db: this.db,
        key: this.key,
        finalizeCommandOutbox: this.#finalizeCommandOutbox,
        readPage: page => this.#readReplayPage(page),
      }).pipe(
        Effect.provideService(AggregateVersionChains, {
          getRepo: getAggregateVersionChain,
        }),
        effect => makeWorkerRpcEnvelope(effect),
      ),
    );
  }

  /** Only the owner release's authorized fresh Session open uses this path. */
  async admitInitializationCommand(
    input: typeof AggregateInitializationInputSchema.Type,
  ) {
    return runWorkerPromise(
      Schema.decodeUnknownEffect(AggregateInitializationInputSchema)(input, {
        onExcessProperty: 'error',
      }).pipe(
        mapParseError({
          code: 'authorization-command-invalid',
          prefix: 'Invalid Session initializer',
        }),
        Effect.flatMap(command => this.#admitFreshCommand(command)),
        effect => makeWorkerRpcEnvelope(effect),
      ),
    );
  }

  #admitDirectCommand(input: typeof DirectAggregateCommandSchema.Type) {
    return Schema.decodeUnknownEffect(DirectAggregateCommandSchema)(input, {
      onExcessProperty: 'error',
    }).pipe(
      mapParseError({
        code: 'system-command-input-invalid',
        prefix: 'Invalid direct command',
      }),
      Effect.flatMap(command => this.#admitFreshCommand(command)),
    );
  }

  #admitFreshCommand(
    command:
      | typeof DirectAggregateCommandSchema.Type
      | typeof AggregateInitializationInputSchema.Type,
  ) {
    return Effect.gen({ self: this }, function* () {
      if (!this.#isThisAggregate(command)) {
        return yield* makeZerospinError('aggregate-command-scope-mismatch');
      }
      yield* Effect.promise(this.activate);
      const systemSpec = yield* this.#validateFreshCommand(command);
      if ('claims' in command) {
        yield* requireSessionAccess({
          ...this.key,
          ...command,
          origin: 'direct',
        });
      }
      return yield* admitDirectAggregateCommandTx(this.db, {
        command,
        key: this.key,
        systemSpec,
      }).pipe(this.repoAlarms.commitWithRecovery);
    }).pipe(Effect.scoped);
  }
}
