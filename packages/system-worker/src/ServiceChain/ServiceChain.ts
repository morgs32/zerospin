import {
  ActorFactsSchema,
  AgentServiceSubmissionSchema,
  CommandScheduleSchema,
  DirectServiceCommandSchema,
  ScheduledServiceAdmissionSchema,
  ServiceInitializationInputSchema,
  ServiceNodePushSchema,
  type RecordedServiceInputSchema,
} from '@zerospin/core/contracts/CommandSchema';
import type { IEvaluatedServiceCommand } from '@zerospin/core/contracts/evaluatedServiceCommand';
import { VersionSchema } from '@zerospin/core/declaration/VersionSchema';
import { getOwnerReleaseBindingName } from '@zerospin/core/system/ownerReleaseDeployment';
import { readRpcEnvelope } from '@zerospin/core/utils/readRpcEnvelope';
import {
  ensureZerospinError,
  makeZerospinError,
  mapParseError,
  type IErrorJson,
  type IZerospinError,
  type IZerospinErrorJson,
} from '@zerospin/error';
import { type IRpcEnvelope } from '@zerospin/logger';
import { DurableObject, RpcTarget } from 'cloudflare:workers';
import { asc, eq, isNull } from 'drizzle-orm';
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
import { admitRecordedCommandFromServiceChain } from '../commandOperations/admitRecordedCommand.js';
import { makeCommandDeliveryQueue } from '../commandOperations/makeCommandDeliveryQueue.js';
import {
  aggregateCommandProducer,
  readRecordedAdmissionEvidence,
  serviceCommandProducer,
  type IRecordedPosition,
} from '../commandOperations/recordedCommandProducer.js';
import { readSelectionAssignments } from '../commandOperations/selectionAssignments.js';
import {
  AggregateSelectionAssignmentsSchema,
  AggregateSelectionBatchSchema,
} from '../commandOperations/selectionDelivery.js';
import { restoreSettlementRow } from '../commandOperations/settlementStorage.js';
import { readScheduledCommandAdmission } from '../commandSchedule/scheduledCommandAdmissions.js';
import { ServiceExternalContinuationSchema } from '../externalOperations/invocationStorage.js';
import { makeInvocationDispatch } from '../externalOperations/makeInvocationDispatch.js';
import { getSystemSpec } from '../getSystemSpec/getSystemSpec.js';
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
import { aggregateSelectionWhere } from '../makeSelectionFanoutQueue/selectionBindingColumns.js';
import { isLocalRelease } from '../ownerOperations/bindReleaseRepoNamespace.js';
import { getEmittingSystemSpec } from '../ownerOperations/getEmittingSystemSpec.js';
import type { IOriginalDeliveryWorker } from '../ownerOperations/ownerReleaseWorkerBindings.js';
import { getServiceVersionChain } from '../ownerOperations/releaseRepoNamespaces.js';
import '../SystemRepo/registerRepo/systemRepoNamespaces.js';
import {
  validateReleaseAdmission,
  type ServiceAdmissionInputSchema,
} from '../ownerOperations/validateReleaseAdmission.js';
import { readPublishedPush } from '../readPublishedPush.js';
import { ServiceVersionChains } from '../repoServices/ServiceVersionChains.js';
import { resourcePageRequest } from '../resourceBranch/readResourceChangePage.js';
import type {
  IBranchScheduleRead,
  IResourceBranchCursor,
  IResourceBranchPage,
} from '../resourceBranch/resourceBranch.js';
import {
  makeWorkerRpcEnvelope,
  runWorkerInvocation,
} from '../runWorkerInvocation/runWorkerInvocation.js';
import { getServiceActorChain } from '../ServiceActorChain/getServiceActorChain.js';
import {
  prepareServiceReplayInput,
  type IServiceReplayRequest,
} from '../serviceReplayAdapter/prepareServiceReplayInput.js';
import { getServiceVersionRepo } from '../ServiceVersionRepo/getServiceVersionRepo.js';
import { requireServiceAccess } from '../ServiceVersionRepo/requireServiceAccess.js';
import { serviceVersionRepoNameUtils } from '../ServiceVersionRepo/serviceVersionRepoName.js';
import type {
  IServiceOriginalCommandReceiver,
  IServiceOriginalCommandSubscriber,
  IServiceVersionRepo,
} from '../ServiceVersionRepo/types.js';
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

import { acknowledgeServiceBranch } from './acknowledgeServiceBranch.js';
import {
  admitAggregateSelectionBatch,
  requireAggregateSelection,
} from './admitAggregateSelection.js';
import {
  admitCommandContinuation,
  readPendingCommandDelivery,
  readVerifiedCommandDelivery,
} from './admitCommandContinuation.js';
import { admitDirectServiceCommandTx } from './admitDirectServiceCommandTx.js';
import {
  admitExternalContinuation,
  type IServiceExternalContinuation,
} from './admitExternalContinuation.js';
import { admitFromServiceNode } from './admitFromServiceNode/admitFromServiceNode.js';
import { admitRecordedServiceCommand } from './admitRecordedServiceCommand.js';
import { admitScheduledServiceCommandTx } from './admitScheduledServiceCommandTx.js';
import {
  admitServiceAgentCommandTx,
  matchesServiceAgentProducer,
} from './admitServiceAgentCommandTx.js';
import { compactServiceHistory } from './compactServiceHistory.js';
import {
  enrollServiceReleases,
  pendingServiceBranches,
  readServiceEnrollment,
  reserveServiceRelease,
  type IServiceEnrollment,
} from './enrollServiceReleases/enrollServiceReleases.js';
import { executeCommand } from './executeCommand/executeCommand.js';
import { executeCommandsThrough } from './executeCommandsThrough/executeCommandsThrough.js';
import { executeDirectCommand } from './executeDirectCommand/executeDirectCommand.js';
import { inspectWork } from './inspectWork.js';
import { onRepoStartup } from './onRepoStartup/onRepoStartup.js';
import { prepareRecordedServiceDelivery } from './prepareRecordedServiceDelivery.js';
import { readPendingServiceCommand } from './readPendingServiceCommand.js';
import { readReplayCommandsPage } from './readReplayCommandsPage.js';
import { readServiceCommand } from './readServiceCommand.js';
import { readServiceCommandOccurrence } from './readServiceCommandOccurrence.js';
import { recordOriginalCommandOutcomeTx } from './recordOriginalCommandOutcomeTx.js';
import {
  registerServiceNodeTx,
  type IServiceNodeRegistration,
} from './registerServiceNodeTx.js';
import { serviceChainDbConfig } from './serviceChainDbConfig.js';
import { serviceChainMigratableDORepoConfig } from './serviceChainMigratableDORepoConfig.js';
import type { IServiceCommandOccurrence } from './types.js';

type IOriginalDeliveryNamespace = DurableObjectNamespace<
  Rpc.DurableObjectBranded & IServiceOriginalCommandReceiver
>;

export class ServiceChain
  extends makeMigratableDORepo(DurableObject<Cloudflare.Env>, {
    repoType: 'ServiceChain',
    getSystemSpecHash: () => readExecutingSystemSpec().hash,
    managedRuntime: frameworkWorkerRuntime,
    runInvocation: runWorkerInvocation,
    encodeRpcOutcome: makeWorkerRpcEnvelope,
    namespaceBinding: 'SERVICE_CHAIN',
    migratableDORepoConfig: serviceChainMigratableDORepoConfig,
  })
  implements IFanoutRepo<'replayCommandsFanout', IServiceVersionRepo>
{
  readonly #getOriginalCommandReceiver;

  async readServiceBranchPage(props: {
    serviceVersion: number;
    cursor: IResourceBranchCursor | null;
    schedule?: IBranchScheduleRead;
  }): Promise<IRpcEnvelope<IResourceBranchPage, IZerospinErrorJson>> {
    return runWorkerPromise(
      Effect.gen({ self: this }, function* () {
        if (!Schema.is(VersionSchema)(props.serviceVersion)) {
          return yield* makeZerospinError('service-input-cursor-invalid');
        }
        if (
          !Schema.is(resourcePageRequest)({
            cursor: props.cursor,
            index: undefined,
            ...(props.schedule ? { schedule: props.schedule } : {}),
          })
        ) {
          return yield* makeZerospinError('service-branch-cursor-invalid');
        }
        yield* Effect.promise(this.activate);
        const spec = yield* getEmittingSystemSpec({
          serviceName: this.key.serviceName,
          serviceVersion: props.serviceVersion,
        });
        const predecessor =
          spec.services[this.key.serviceName]?.releases[props.serviceVersion]
            ?.branchFrom;
        if (predecessor === undefined) {
          return yield* makeZerospinError('service-branch-predecessor-missing');
        }
        const { replaySubscribers } = this.schema;
        const subscriber = this.db
          .select()
          .from(replaySubscribers)
          .where(eq(replaySubscribers.serviceVersion, props.serviceVersion))
          .get();
        const minimumServiceIndex = subscriber?.pendingBranchFloor;
        if (minimumServiceIndex == null) {
          return yield* makeZerospinError('service-branch-import-not-pending');
        }
        const compactedThrough =
          this.db.select().from(this.schema.finalizedPosition).get()
            ?.compactedThroughIndex ?? 0;
        const readFloor = Math.max(minimumServiceIndex, compactedThrough);
        const repo = yield* getServiceVersionRepo({
          key: { ...this.key, serviceVersion: predecessor },
        });
        const readPage = Effect.promise(() =>
          repo.readPage(props.cursor, readFloor, props.schedule),
        ).pipe(Effect.flatMap(readRpcEnvelope));
        return yield* readPage.pipe(
          Effect.catch(error => {
            if (
              error.code !== 'service-branch-predecessor-pending' ||
              readFloor === 0
            ) {
              return Effect.fail(error);
            }
            // An omitted predecessor can pull the branch floor after ordinary fanout stops.
            return Effect.promise(() => repo.catchupCommands(readFloor)).pipe(
              Effect.flatMap(readRpcEnvelope),
              Effect.andThen(readPage),
            );
          }),
        );
      }).pipe(effect => makeWorkerRpcEnvelope(effect)),
    );
  }

  async prepareServiceReplayInput(request: IServiceReplayRequest) {
    return runWorkerPromise(
      prepareServiceReplayInput({
        activate: this.activate,
        request,
        key: this.key,
        db: this.db,
        env: this.env,
      }).pipe(
        Effect.provideService(ServiceVersionChains, {
          getRepo: getServiceVersionChain,
        }),
        effect => makeWorkerRpcEnvelope(effect),
      ),
    );
  }

  readonly recoveryRegistry = makeRecoveryRegistry(this.repoAlarms);

  readonly #scheduledAdmission = Semaphore.makeUnsafe(1);
  readonly #releaseWork = makeChainReleaseWork({
    repoType: 'ServiceChain',
    repoName: this.name,
    durableObjectId: this.ctx.id.toString(),
    release: serviceVersion => ({
      serviceName: this.key.serviceName,
      serviceVersion,
    }),
    inspectWork: serviceVersion =>
      inspectWork(this.db, this.key, serviceVersion),
  });

  async inspectReleaseWork(
    serviceVersion: number,
    registrationId: string,
  ): Promise<
    IRpcEnvelope<
      { durableObjectId: string; work: readonly IChainWorkStep[] },
      IZerospinErrorJson
    >
  > {
    await this.activate();
    return runWorkerPromise(
      makeWorkerRpcEnvelope(
        this.#releaseWork.inspect(serviceVersion, registrationId),
      ),
    );
  }

  constructor(
    ctx: DurableObjectState,
    env: {
      SERVICE_VERSION_REPO: IOriginalDeliveryNamespace;
      ZEROSPIN_HOSTED_SERVICE_DISPATCH?: IOriginalDeliveryWorker;
      ZEROSPIN_HOSTED_INSTANCE_ROUTING?: IOriginalDeliveryWorker;
      [binding: `ZEROSPIN_RELEASE_${string}`]:
        | IOriginalDeliveryWorker
        | undefined;
    } & Cloudflare.Env,
  ) {
    super(ctx, env);
    registerHistoryDelivery({
      db: this.db,
      table: this.schema.actorCommandOutbox,
      recoveryRegistry: this.recoveryRegistry,
      decodeRow: input =>
        restoreHistoryOutcomeRow(
          Schema.decodeUnknownSync(
            serviceChainDbConfig.tables.actorCommandOutbox.codec,
          )(input),
        ),
      append: ({ identity, command }) =>
        Effect.gen({ self: this }, function* () {
          const sourceKey = {
            ...this.key,
            actorName: command.actorName,
            identity,
          };
          const destination = yield* getServiceActorChain({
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
    // Grant only the original-command outbox access to the release's receiver.
    this.#getOriginalCommandReceiver = Effect.fn(function* (
      key: Parameters<typeof serviceVersionRepoNameUtils.makeName>[0],
    ) {
      const binding = getOwnerReleaseBindingName(key);
      if (isLocalRelease('SERVICE_VERSION_REPO', binding)) {
        const name = yield* serviceVersionRepoNameUtils.makeName(key);
        const repo = env.SERVICE_VERSION_REPO.getByName(name);
        return {
          receive: (commands: readonly IServiceCommandOccurrence[]) =>
            repo.deliverCommands(commands),
        };
      }
      const worker =
        env.ZEROSPIN_HOSTED_SERVICE_DISPATCH ??
        env[binding] ??
        env.ZEROSPIN_HOSTED_INSTANCE_ROUTING;
      if (!worker) {
        return yield* Effect.die(
          new Error('Missing owner release binding ' + binding),
        );
      }
      return {
        receive: (commands: readonly IServiceCommandOccurrence[]) =>
          worker.deliverServiceCommands(key, commands),
      };
    });
    this.recoveryRegistry.register(
      'initializeServiceBranches',
      Effect.gen({ self: this }, function* () {
        const pending = pendingServiceBranches(this.db).all();
        // Opening the child lets its startup resume the resource import. Child
        // RPCs can enter this Chain while the background operation awaits startup.
        const outcomes = yield* Effect.forEach(
          pending,
          ({ serviceVersion }) =>
            getServiceVersionRepo({
              key: { ...this.key, serviceVersion },
            }).pipe(
              Effect.flatMap(repo => Effect.promise(() => repo.awaitStartup())),
              Effect.flatMap(readRpcEnvelope),
              Effect.exit,
            ),
          { concurrency: 'unbounded' },
        );
        const failed = outcomes.find(Exit.isFailure);
        if (failed) return yield* Effect.failCause(failed.cause);
      }),
      () => !!pendingServiceBranches(this.db).get(),
    );
  }

  readonly #replayCommandsFanout: IFanoutQueue<
    'replayCommandsFanout',
    { systemId: string; serviceName: string; serviceVersion: number },
    IServiceCommandOccurrence,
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
    db: this.db,
    key: this.key,
    recoveryRegistry: this.recoveryRegistry,
    subscriberTable: this.schema.replaySubscribers,
    subscriberIdentityColumns: {
      serviceVersion: this.schema.replaySubscribers.serviceVersion,
    },
    subscriberIndexColumn:
      this.schema.replaySubscribers.acknowledgedServiceIndex,
    subscriberPrefixColumn:
      this.schema.replaySubscribers.initializationThroughIndex,
    subscribersWhere: [
      eq(this.schema.replaySubscribers.listed, true),
      isNull(this.schema.replaySubscribers.pendingBranchFloor),
    ],
    acknowledge: compactServiceHistory,
    subscriberIdentityFromKey: key =>
      Effect.gen({ self: this }, function* () {
        if (
          this.env.ZEROSPIN_HOSTED_DEPLOYMENT_KEY ||
          this.env.ZEROSPIN_HOSTED_SERVICE_DISPATCH
        ) {
          yield* getSystemSpec(key.systemId, {
            serviceName: key.serviceName,
            serviceVersion: key.serviceVersion,
          }).pipe(
            Effect.mapError(() =>
              makeZerospinError('service-version-unsupported'),
            ),
          );
        }
        return { serviceVersion: key.serviceVersion };
      }),
    subscriberKeyFromIdentity: identity =>
      Effect.succeed({ ...this.key, ...identity }),
    ...(this.env.ZEROSPIN_HOSTED_DEPLOYMENT_KEY ||
    this.env.ZEROSPIN_HOSTED_SERVICE_DISPATCH
      ? {}
      : {
          availableSubscriberIdentities: Object.values(
            readExecutingSystemSpec().services[this.key.serviceName]
              ?.releases ?? {},
          ).map(release => ({ serviceVersion: release.version })),
        }),
    subscriberKeySchema: Schema.Struct({
      systemId: Schema.String,
      serviceName: Schema.String,
      serviceVersion: VersionSchema,
    }),
    readTip: () =>
      this.db.select().from(this.schema.finalizedPosition).get()?.lastIndex ??
      0,
    readPage: page => this.#readReplayPage(page),
    openReceiver: key =>
      getServiceVersionRepo({ key }).pipe(
        Effect.map(repo => ({
          receive: (
            page: Parameters<IServiceVersionRepo['replayCommands']>[0],
          ) => repo.replayCommands(page),
        })),
      ),
  });

  /** Read replay input without transferring the Chain's queue to the consuming release. */
  async readReplayPage(page: { afterIndex: number; maxIndex?: number }) {
    return this.#replayCommandsFanout.getPage(page);
  }

  async subscribeReplay(
    props: Parameters<ServiceChain['replayCommandsFanout']['subscribe']>[0],
  ) {
    return this.#replayCommandsFanout.subscribe(props);
  }

  get replayCommandsFanout(): IFanoutQueue<
    'replayCommandsFanout',
    { systemId: string; serviceName: string; serviceVersion: number },
    IServiceCommandOccurrence,
    IZerospinError | IZerospinErrorJson
  > {
    void this.activate();
    return this.#replayCommandsFanout;
  }

  // The oldest pending command fixes the executing release. Its evaluated
  // reply must reach recordOriginalCommandOutcomeTx before the next original.
  readonly #executeCommandOutbox: IWorkerOutboxQueue<
    'executeCommandOutbox',
    IServiceCommandOccurrence,
    readonly IEvaluatedServiceCommand[],
    IZerospinError | IZerospinErrorJson
  > = makeOutboxQueue({
    RpcTarget,
    managedRuntime: frameworkWorkerRuntime,
    runInvocation: runWorkerInvocation,
    background: promise => this.ctx.waitUntil(promise),
    name: 'executeCommandOutbox',
    db: this.db,
    recoveryRegistry: this.recoveryRegistry,
    outboxTable: serviceChainDbConfig.schema.commands,
    indexColumnName: 'serviceIndex',
    pageSize: 1,
    storage: {
      readPage: throughIndex => {
        const row = readPendingServiceCommand(this.db, throughIndex);
        return row === undefined
          ? []
          : [
              {
                row: readServiceCommandOccurrence(row, this.key),
                index: row.serviceIndex,
              },
            ];
      },
      hasPending: throughIndex =>
        readPendingServiceCommand(this.db, throughIndex) !== undefined,
      acknowledge: (
        indices,
        finalizations: readonly IEvaluatedServiceCommand[],
      ) =>
        recordOriginalCommandOutcomeTx(
          this.db,
          indices,
          finalizations,
          this.key,
        ),
    },
    subscriber: (
      rows,
    ): Effect.Effect<
      Pick<IServiceOriginalCommandSubscriber, 'receive'>,
      | Effect.Error<ReturnType<typeof serviceVersionRepoNameUtils.makeName>>
      | IZerospinError<'service-original-delivery-invalid'>,
      never
    > =>
      Effect.gen({ self: this }, function* () {
        const row = rows[0];
        if (
          rows.length !== 1 ||
          row === undefined ||
          row.origin === 'subscription'
        ) {
          return yield* makeZerospinError('service-original-delivery-invalid');
        }
        return yield* this.#getOriginalCommandReceiver({
          ...this.key,
          serviceVersion: row.serviceVersion,
        });
      }),
  });

  get executeCommandOutbox(): IWorkerOutboxQueue<
    'executeCommandOutbox',
    IServiceCommandOccurrence,
    readonly IEvaluatedServiceCommand[],
    IZerospinError | IZerospinErrorJson
  > {
    void this.activate();
    return this.#executeCommandOutbox;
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
      admitRecordedCommandFromServiceChain({ source: this.key, delivery }),
    commitWithRecovery: this.repoAlarms.commitWithRecovery,
    outboxTable: this.schema.commandOperationOutbox,
    indexColumnName: 'serviceIndex',
    readPending: () => {
      const rows = this.db
        .select()
        .from(this.schema.commandOperationOutbox)
        .orderBy(
          asc(this.schema.commandOperationOutbox.serviceIndex),
          asc(this.schema.commandOperationOutbox.operationIndex),
        )
        .all();
      return rows.map(row => {
        const { serviceIndex: sourceIndex, ...delivery } = Effect.runSync(
          serviceChainDbConfig.tables.commandOperationOutbox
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
      serviceName: this.key.serviceName,
      serviceVersion: delivery.serviceVersion,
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
          key: { serviceName: this.key.serviceName },
          commitWithRecovery: this.repoAlarms.commitWithRecovery,
        });
      }).pipe(Effect.scoped),
  });

  readonly #invocationDispatch = makeInvocationDispatch({
    db: this.db,
    background: effect => this.ctx.waitUntil(runWorkerPromise(effect)),
    progress: this.schema.externalInvocationProgress,
    progressVersion: this.schema.externalInvocationProgress.serviceVersion,
    outbox: this.schema.externalOperationOutbox,
    outboxVersion: this.schema.externalOperationOutbox.serviceVersion,
    enqueue: (serviceVersion, row) =>
      Effect.gen({ self: this }, function* () {
        const { serviceVersion: _version, ...assignment } =
          yield* serviceChainDbConfig.tables.externalOperationOutbox.decodeRow(
            row,
          );
        const repo = yield* getServiceVersionRepo({
          key: { ...this.key, serviceVersion },
        });
        return yield* Effect.promise(() =>
          repo.enqueueInvocation(assignment),
        ).pipe(Effect.flatMap(readRpcEnvelope));
      }),
  });

  async getServiceCommand(props: {
    serviceIndex: number;
  }): Promise<
    IRpcEnvelope<IServiceCommandOccurrence | null, IZerospinErrorJson>
  > {
    return runWorkerPromise(
      Effect.gen({ self: this }, function* () {
        const { serviceIndex } = yield* Schema.decodeUnknownEffect(
          Schema.Struct({
            serviceIndex: Schema.Number.check(
              Schema.isInt(),
              Schema.isGreaterThan(0),
              Schema.isLessThanOrEqualTo(Number.MAX_SAFE_INTEGER),
            ),
          }),
        )(props, { onExcessProperty: 'error' }).pipe(
          mapParseError({
            code: 'service-input-cursor-invalid',
            prefix: 'Invalid admitted input cursor',
          }),
        );
        yield* Effect.promise(this.activate);
        return yield* readServiceCommand({
          db: this.db,
          key: this.key,
          serviceIndex,
        }).pipe(
          Effect.provideService(ServiceVersionChains, {
            getRepo: getServiceVersionChain,
          }),
        );
      }).pipe(effect => makeWorkerRpcEnvelope(effect)),
    );
  }

  /** Execute through this admitted position and return its original evaluation. */
  async executeCommand(props: {
    serviceIndex: number;
  }): Promise<IRpcEnvelope<IEvaluatedServiceCommand, IZerospinErrorJson>> {
    return runWorkerPromise(
      Effect.gen({ self: this }, function* () {
        const { serviceIndex } = yield* Schema.decodeUnknownEffect(
          Schema.Struct({
            serviceIndex: Schema.Number.check(
              Schema.isInt(),
              Schema.isBetween({
                minimum: 1,
                maximum: Number.MAX_SAFE_INTEGER,
              }),
            ),
          }),
        )(props, { onExcessProperty: 'error' }).pipe(
          mapParseError({
            code: 'service-execution-index-invalid',
            prefix: 'Invalid Service command position',
          }),
        );
        yield* Effect.promise(this.activate);
        return yield* executeCommand({
          db: this.db,
          key: this.key,
          serviceIndex,
          executeCommandOutbox: this.#executeCommandOutbox,
        });
      }).pipe(
        Effect.provideService(ServiceVersionChains, {
          getRepo: getServiceVersionChain,
        }),
        effect => makeWorkerRpcEnvelope(effect),
      ),
    );
  }

  /** Execute originals only through the fixed admitted checkpoint captured by this call. */
  async executeCommandsThrough(
    serviceIndex?: number,
  ): Promise<
    IRpcEnvelope<
      Effect.Success<ReturnType<typeof executeCommandsThrough>>,
      IErrorJson<Effect.Error<ReturnType<typeof executeCommandsThrough>>>
    >
  > {
    return runWorkerPromise(
      Effect.gen({ self: this }, function* () {
        if (
          serviceIndex !== undefined &&
          (!Number.isSafeInteger(serviceIndex) || serviceIndex < 0)
        ) {
          return yield* makeZerospinError('service-execution-index-invalid');
        }
        yield* Effect.promise(this.activate);
        return yield* executeCommandsThrough({
          db: this.db,
          serviceIndex,
          executeCommandOutbox: this.#executeCommandOutbox,
        });
      }).pipe(effect => makeWorkerRpcEnvelope(effect)),
    );
  }

  override onRepoStartup() {
    return onRepoStartup({
      db: this.db,
      key: this.key,
      hosted: !!(
        this.env.ZEROSPIN_HOSTED_DEPLOYMENT_KEY ||
        this.env.ZEROSPIN_HOSTED_SERVICE_DISPATCH ||
        readServiceEnrollment(this.ctx.storage.kv)
      ),
      recoveryRegistry: this.recoveryRegistry,
    });
  }

  async enrollServiceReleases(input: IServiceEnrollment) {
    return runWorkerPromise(
      enrollServiceReleases({
        activate: this.activate,
        db: this.db,
        kv: this.ctx.storage.kv,
        recoveryRegistry: this.recoveryRegistry,
        input,
      }).pipe(makeWorkerRpcEnvelope),
    );
  }

  async admitFromServiceNode(props: {
    commands: readonly (typeof ServiceNodePushSchema.Type)[];
  }): Promise<
    IRpcEnvelope<
      Effect.Success<ReturnType<typeof admitFromServiceNode>>,
      IErrorJson<
        | Effect.Error<ReturnType<typeof admitFromServiceNode>>
        | IZerospinError<'service-admission-encode-failed'>
        | IZerospinError<'service-admission-batch-too-large'>
      >
    >
  > {
    return runWorkerPromise(
      Effect.gen({ self: this }, function* () {
        const { commands } = yield* Schema.decodeUnknownEffect(
          Schema.Struct({
            commands: Schema.Array(
              ServiceNodePushSchema.check(
                Schema.makeFilter(
                  command =>
                    command.serviceName === this.key.serviceName || {
                      path: ['serviceName'],
                      issue: 'Command does not match the bound service',
                    },
                ),
              ),
            ),
          }),
        )(props, { concurrency: 1, onExcessProperty: 'error' }).pipe(
          mapParseError({
            code: 'service-admission-encode-failed',
            prefix: 'Invalid service admission',
          }),
        );
        if (commands.length > 64) {
          return yield* makeZerospinError('service-admission-batch-too-large');
        }
        if (commands.length === 0) {
          return [];
        }
        yield* Effect.promise(this.activate);
        return yield* admitFromServiceNode({
          commands,
          db: this.db,
          key: this.key,
          admission: this.#releaseWork.admission,
          commitWithRecovery: this.repoAlarms.commitWithRecovery,
        });
      }).pipe(
        Effect.provideService(ServiceVersionChains, {
          getRepo: getServiceVersionChain,
        }),
        Effect.scoped,
        effect => makeWorkerRpcEnvelope(effect),
      ),
    );
  }

  /** Establish or verify the authenticated Node's producer binding. */
  async registerNode(props: IServiceNodeRegistration) {
    return runWorkerPromise(
      Effect.gen({ self: this }, function* () {
        const registration = yield* Schema.decodeUnknownEffect(
          Schema.Struct({
            nodeId: Schema.NonEmptyString,
            serviceVersion: VersionSchema,
            sessionName: Schema.NonEmptyString,
            actorName: Schema.NonEmptyString,
            actorVersion: VersionSchema,
            claims: ActorFactsSchema,
            create: Schema.Boolean,
          }) satisfies Schema.Schema<IServiceNodeRegistration>,
        )(props, { onExcessProperty: 'error' }).pipe(
          mapParseError({
            code: 'service-node-registration-invalid',
            prefix: 'Invalid Service Node registration',
          }),
        );
        yield* Effect.promise(this.activate);
        // Reject a changed producer binding before consulting the requested release.
        const registered = yield* registerServiceNodeTx(this.db, {
          ...registration,
          create: false,
        });
        yield* requireServiceAccess({ ...this.key, ...registration });
        if (registered || !registration.create) return registered;
        return yield* registerServiceNodeTx(this.db, registration);
      }).pipe(effect => makeWorkerRpcEnvelope(effect)),
    );
  }

  readonly #verifyServiceRetirementDrain = Effect.fn(
    'ServiceChain.verifyServiceRetirementDrain',
  )(
    function* (
      this: ServiceChain,
      props: {
        position: IRecordedPosition;
        command: typeof RecordedServiceInputSchema.Type;
      },
    ) {
      const { position, command } = props;
      const record = yield* readPendingCommandDelivery({
        db: this.db,
        position,
      });
      return (
        record !== undefined &&
        record.pending.serviceVersion === command.serviceVersion &&
        record.pending.finalizedAt === null &&
        record.observed.command.type === 'service' &&
        isEqual(record.observed.command.command, command)
      );
    }.bind(this),
  );

  #validateFreshCommand(command: typeof ServiceAdmissionInputSchema.Type) {
    if (command.serviceName !== this.key.serviceName) {
      return Effect.fail(makeZerospinError('service-command-scope-mismatch'));
    }
    return this.#releaseWork
      .admission(command.serviceVersion)
      .pipe(Effect.andThen(validateReleaseAdmission(command)));
  }

  readonly #validateRecordedCommand = (
    command: typeof RecordedServiceInputSchema.Type,
    source: string,
    position: IRecordedPosition,
  ) =>
    readRecordedAdmissionEvidence({
      validate:
        command.serviceName !== this.key.serviceName
          ? Effect.fail(makeZerospinError('service-command-scope-mismatch'))
          : this.#releaseWork.admission(command.serviceVersion).pipe(
              Effect.catchIf(
                error =>
                  error.code === 'owner-release-retired' &&
                  source === serviceCommandProducer.address(this.key),
                error =>
                  Effect.gen({ self: this }, function* () {
                    if (
                      !(yield* this.#verifyServiceRetirementDrain({
                        command,
                        position,
                      }))
                    ) {
                      return yield* Effect.fail(error);
                    }
                    yield* this.#releaseWork.drain(command.serviceVersion);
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
        serviceName: command.serviceName,
        serviceVersion: command.serviceVersion,
      }),
    });

  // Starting a cold ServiceChain registers it and enrolls its releases.
  // Verify the declaration first for both assignment reads and admission.
  #openAggregateSelection(
    delivery: Parameters<typeof requireAggregateSelection>[0]['delivery'],
  ) {
    return Effect.gen({ self: this }, function* () {
      const registered = yield* getEmittingSystemSpec({
        serviceName: this.key.serviceName,
        serviceVersion: delivery.binding.serviceVersion,
      });
      const binding = yield* requireAggregateSelection({
        delivery,
        registered,
        key: this.key,
      });
      yield* Effect.promise(this.activate);
      return { binding, registered };
    });
  }

  async getAggregateSelectionAssignments(
    props: typeof AggregateSelectionAssignmentsSchema.Type,
  ) {
    return runWorkerPromise(
      Effect.gen({ self: this }, function* () {
        const request = yield* Schema.decodeUnknownEffect(
          AggregateSelectionAssignmentsSchema,
        )(props, { onExcessProperty: 'error' }).pipe(
          mapParseError({
            code: 'selection-binding-invalid',
            prefix: 'Invalid Aggregate selection assignment request',
          }),
        );
        const { binding } = yield* this.#openAggregateSelection(request);
        return readSelectionAssignments({
          db: this.db,
          binding,
          through: request.through,
          streamWhere: aggregateSelectionWhere,
        });
      }).pipe(effect => makeWorkerRpcEnvelope(effect)),
    );
  }

  async admitAggregateSelection(
    props: typeof AggregateSelectionBatchSchema.Type,
  ) {
    return runWorkerPromise(
      Effect.gen({ self: this }, function* () {
        const delivery = yield* Schema.decodeUnknownEffect(
          AggregateSelectionBatchSchema,
        )(props, {
          onExcessProperty: 'error',
        }).pipe(
          mapParseError({
            code: 'selection-delivery-invalid',
            prefix: 'Invalid Aggregate selection delivery',
          }),
        );
        const { registered } = yield* this.#openAggregateSelection({
          source: delivery.source,
          binding: delivery.binding,
          input: delivery.inputs[0]!,
        });
        // Selection delivery keeps its immutable binding even if that release
        // can no longer admit application work.
        return yield* admitAggregateSelectionBatch({
          delivery,
          registered,
          key: this.key,
          db: this.db,
          commitWithRecovery: this.repoAlarms.commitWithRecovery,
        }).pipe(
          Effect.provideService(ServiceVersionChains, {
            getRepo: getServiceVersionChain,
          }),
        );
      }).pipe(effect => makeWorkerRpcEnvelope(effect)),
    );
  }

  async admitFromAggregateChain(props: {
    source: typeof aggregateCommandProducer.schema.Type;
    position: IRecordedPosition;
    command: typeof RecordedServiceInputSchema.Type;
  }) {
    return this.#admitRecorded(aggregateCommandProducer, props);
  }

  async admitFromServiceChain(props: {
    source: typeof serviceCommandProducer.schema.Type;
    position: IRecordedPosition;
    command: typeof RecordedServiceInputSchema.Type;
  }) {
    return this.#admitRecorded(serviceCommandProducer, props);
  }

  #admitRecorded<SOURCE extends { systemId: string }>(
    producer: {
      schema: Schema.Codec<SOURCE>;
      address: (source: SOURCE) => string;
    },
    props: {
      source: SOURCE;
      position: IRecordedPosition;
      command: typeof RecordedServiceInputSchema.Type;
    },
  ) {
    return runWorkerPromise(
      Effect.gen({ self: this }, function* () {
        const { delivery, evidence } = yield* prepareRecordedServiceDelivery({
          chain: this,
          producer,
          input: props,
          validateFresh: this.#validateRecordedCommand,
        });
        return yield* admitRecordedServiceCommand(
          this.db,
          {
            ...delivery,
            key: this.key,
            commitWithRecovery: this.repoAlarms.commitWithRecovery,
          },
          evidence,
        ).pipe(
          Effect.provideService(ServiceVersionChains, {
            getRepo: getServiceVersionChain,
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

  async admitFromServiceAgentNode(
    input: Omit<
      Parameters<typeof admitServiceAgentCommandTx>[1],
      'key' | 'published'
    >,
  ) {
    return runWorkerPromise(
      Effect.gen({ self: this }, function* () {
        const props = yield* Schema.decodeUnknownEffect(
          Schema.Struct({
            source: Schema.Struct({
              systemId: Schema.NonEmptyString,
              serviceName: Schema.NonEmptyString,
              agentName: Schema.NonEmptyString,
            }),
            pushIndex: VersionSchema,
            command: AgentServiceSubmissionSchema,
          }),
        )(input, { onExcessProperty: 'error' }).pipe(
          mapParseError({
            code: 'service-command-producer-invalid',
            prefix: 'Invalid Service Agent push',
          }),
        );
        const { source, command } = props;
        if (!matchesServiceAgentProducer(this.key, source, command)) {
          return yield* makeZerospinError('service-command-producer-mismatch');
        }
        yield* Effect.promise(this.activate);
        const readPosition = () =>
          readActiveProducerPosition(
            this.db,
            props.source.agentName,
            props.command.agentVersion,
          );
        const lastPushIndex = yield* readPosition();
        if (props.pushIndex > lastPushIndex + 1) {
          return yield* makeZerospinError(
            'service-agent-producer-index-mismatch',
          );
        }
        const registered =
          props.pushIndex === lastPushIndex + 1
            ? yield* this.#validateFreshCommand({
                ...props.command,
                origin: 'scheduled',
                pushIndex: props.pushIndex,
              }).pipe(
                Effect.catch(error =>
                  readPosition().pipe(
                    Effect.flatMap(position =>
                      props.pushIndex <= position
                        ? Effect.succeed(undefined)
                        : Effect.fail(error),
                    ),
                  ),
                ),
              )
            : undefined;
        const submission = { ...props, key: this.key };
        const result = yield* admitServiceAgentCommandTx(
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
            this.db.select().from(this.schema.finalizedPosition).get()
              ?.compactedThroughIndex ?? 0,
          readPage: page => this.#readReplayPage(page),
          matches: row =>
            row.origin === 'scheduled' &&
            'agentName' in row &&
            row.agentName === command.agentName &&
            row.agentVersion === command.agentVersion &&
            row.pushIndex === submission.pushIndex,
        });
        return yield* admitServiceAgentCommandTx(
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

  /** Protect every available admitted command after the durable compaction floor. */
  async beginServiceBranch(props: {
    serviceVersion: number;
  }): Promise<IRpcEnvelope<void, IZerospinErrorJson>> {
    return runWorkerPromise(
      Effect.gen({ self: this }, function* () {
        const { serviceVersion } = yield* Schema.decodeUnknownEffect(
          Schema.Struct({ serviceVersion: VersionSchema }),
        )(props, { onExcessProperty: 'error' }).pipe(
          mapParseError({
            code: 'service-input-cursor-invalid',
            prefix: 'Invalid Service branch',
          }),
        );
        yield* Effect.promise(this.activate);
        const spec = yield* getEmittingSystemSpec({
          serviceName: this.key.serviceName,
          serviceVersion,
        });
        const branch =
          spec.services[this.key.serviceName]?.releases[serviceVersion];
        if (branch?.branchFrom === undefined) {
          return yield* makeZerospinError('service-branch-predecessor-missing');
        }
        // An addressed release may be dormant. Reserve its suffix without changing membership.
        yield* Effect.try({
          try: () =>
            this.db.transaction(tx => reserveServiceRelease(tx, branch, false)),
          catch: error =>
            ensureZerospinError({
              code: 'service-replay-enrollment-failed',
              error,
            }),
        }).pipe(this.repoAlarms.commitWithRecovery);
      }).pipe(effect => makeWorkerRpcEnvelope(effect)),
    );
  }

  /** The child has durably imported and published its inherited prefix. */
  async acknowledgeServiceBranch(props: {
    serviceVersion: number;
    caughtUpThrough: number;
  }): Promise<IRpcEnvelope<void, IZerospinErrorJson>> {
    return runWorkerPromise(
      Effect.gen({ self: this }, function* () {
        const { serviceVersion, caughtUpThrough } =
          yield* Schema.decodeUnknownEffect(
            Schema.Struct({
              serviceVersion: VersionSchema,
              caughtUpThrough: Schema.Number.check(
                Schema.isInt(),
                Schema.isGreaterThanOrEqualTo(0),
              ),
            }),
          )(props, { onExcessProperty: 'error' }).pipe(
            mapParseError({
              code: 'service-input-cursor-invalid',
              prefix: 'Invalid Service branch checkpoint',
            }),
          );
        yield* Effect.promise(this.activate);
        const spec = yield* getEmittingSystemSpec({
          serviceName: this.key.serviceName,
          serviceVersion,
        });
        const releases = spec.services[this.key.serviceName]?.releases ?? {};
        if (releases[serviceVersion]?.branchFrom === undefined) {
          return yield* makeZerospinError('service-branch-predecessor-missing');
        }
        yield* Effect.try({
          try: () =>
            this.db.transaction(tx =>
              acknowledgeServiceBranch(tx, {
                serviceVersion,
                caughtUpThrough,
              }),
            ),
          catch: error =>
            ensureZerospinError({
              code: 'service-branch-acknowledgement-failed',
              error,
            }),
        }).pipe(this.repoAlarms.commitWithRecovery);
      }).pipe(makeWorkerRpcEnvelope),
    );
  }

  /** Arm recovery before appending the direct command. */
  async admitDirectCommand(props: {
    command: typeof DirectServiceCommandSchema.Type;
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

  async admitScheduledServiceCommand(
    input: typeof ScheduledServiceAdmissionSchema.Type,
  ): Promise<
    IRpcEnvelope<
      { id: `cmd_${string}`; serviceIndex: number },
      IZerospinErrorJson
    >
  > {
    return runWorkerPromise(
      Effect.gen({ self: this }, function* () {
        const command = yield* Schema.decodeUnknownEffect(
          ScheduledServiceAdmissionSchema,
        )(input, { onExcessProperty: 'error' }).pipe(
          mapParseError({
            code: 'system-command-input-invalid',
            prefix: 'Invalid scheduled command',
          }),
        );
        if (command.serviceName !== this.key.serviceName) {
          return yield* makeZerospinError('service-command-scope-mismatch');
        }
        yield* Effect.promise(this.activate);
        const admitted = readScheduledCommandAdmission(
          this.db,
          command.schedule,
        );
        if (admitted) {
          return { id: admitted.id, serviceIndex: admitted.ownerIndex };
        }

        yield* this.#validateFreshCommand(command);
        // Arm Chain recovery before the catalog fences the synchronous append.
        return yield* commitScheduledAdmission(
          {
            serviceName: command.serviceName,
            serviceVersion: command.serviceVersion,
          },
          registered =>
            admitScheduledServiceCommandTx(this.db, command, registered),
        ).pipe(this.repoAlarms.commitWithRecovery);
      }).pipe(
        Effect.scoped,
        this.#scheduledAdmission.withPermits(1),
        makeWorkerRpcEnvelope,
      ),
    );
  }

  async admitExternalContinuation(
    input: IServiceExternalContinuation,
  ): Promise<IRpcEnvelope<{ serviceIndex: number }, IZerospinErrorJson>> {
    return runWorkerPromise(
      Effect.gen({ self: this }, function* () {
        const submission = yield* Schema.decodeUnknownEffect(
          Schema.toType(ServiceExternalContinuationSchema),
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
          readSubmission: (serviceVersion, position) =>
            getServiceVersionRepo({
              key: { ...this.key, serviceVersion },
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
    return readReplayCommandsPage(this.db, this.key, page).pipe(
      Effect.provideService(ServiceVersionChains, {
        getRepo: getServiceVersionChain,
      }),
    );
  }

  /** The administrative caller drives the admitted command and its external continuations. */
  async executeDirectCommand(props: {
    command: typeof DirectServiceCommandSchema.Type;
    callerLifetime?: ReadableStream<Uint8Array>;
  }) {
    return runWorkerPromise(
      executeDirectCommand({
        admission: this.#admitDirectCommand(props.command),
        callerLifetime: props.callerLifetime,
        db: this.db,
        key: this.key,
        executeCommandOutbox: this.#executeCommandOutbox,
        readPage: page => this.#readReplayPage(page),
      }).pipe(
        Effect.provideService(ServiceVersionChains, {
          getRepo: getServiceVersionChain,
        }),
        effect => makeWorkerRpcEnvelope(effect),
      ),
    );
  }

  /** Only the owner release's authorized fresh Session open uses this path. */
  async admitInitializationCommand(
    input: typeof ServiceInitializationInputSchema.Type,
  ) {
    return runWorkerPromise(
      Schema.decodeUnknownEffect(ServiceInitializationInputSchema)(input, {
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

  #admitDirectCommand(input: typeof DirectServiceCommandSchema.Type) {
    return Schema.decodeUnknownEffect(DirectServiceCommandSchema)(input, {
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
      | typeof DirectServiceCommandSchema.Type
      | typeof ServiceInitializationInputSchema.Type,
  ) {
    return Effect.gen({ self: this }, function* () {
      yield* Effect.promise(this.activate);
      const registered = yield* this.#validateFreshCommand(command);
      if ('claims' in command) {
        yield* requireServiceAccess({
          ...this.key,
          ...command,
          origin: 'direct',
        });
      }
      return yield* admitDirectServiceCommandTx(
        this.db,
        {
          command,
          key: this.key,
        },
        registered,
      ).pipe(this.repoAlarms.commitWithRecovery);
    }).pipe(Effect.scoped);
  }

  async readPredecessorHistoryPage(props: {
    serviceVersion: number;
    afterIndex: number;
    maxIndex: number;
  }): Promise<
    IRpcEnvelope<
      {
        rows: readonly IEvaluatedServiceCommand[];
        lastIndex: number;
      },
      IZerospinErrorJson
    >
  > {
    return runWorkerPromise(
      Effect.gen({ self: this }, function* () {
        const { serviceVersion, afterIndex, maxIndex } =
          yield* Schema.decodeUnknownEffect(
            Schema.Struct({
              serviceVersion: VersionSchema,
              afterIndex: Schema.Number.check(
                Schema.isInt(),
                Schema.isGreaterThanOrEqualTo(0),
              ),
              maxIndex: Schema.Number.check(
                Schema.isInt(),
                Schema.isGreaterThanOrEqualTo(0),
              ),
            }),
          )(props, { onExcessProperty: 'error' }).pipe(
            mapParseError({
              code: 'service-input-cursor-invalid',
              prefix: 'Invalid inherited Service history page',
            }),
          );
        yield* Effect.promise(this.activate);
        const spec = yield* getEmittingSystemSpec({
          serviceName: this.key.serviceName,
          serviceVersion,
        });
        const predecessorVersion =
          spec.services[this.key.serviceName]?.releases[serviceVersion]
            ?.branchFrom;
        if (
          predecessorVersion === undefined ||
          predecessorVersion >= serviceVersion
        ) {
          return yield* makeZerospinError('service-branch-predecessor-invalid');
        }
        const { replaySubscribers, admissionPosition } = this.schema;
        const subscriber = this.db
          .select()
          .from(replaySubscribers)
          .where(eq(replaySubscribers.serviceVersion, serviceVersion))
          .get();
        if (subscriber === undefined) {
          return yield* makeZerospinError('service-replay-enrollment-missing');
        }
        const throughIndex =
          subscriber.pendingBranchFloor === null
            ? subscriber.initializationThroughIndex
            : (this.db.select().from(admissionPosition).get()?.lastIndex ?? 0);
        if (afterIndex > maxIndex || maxIndex > throughIndex) {
          return yield* makeZerospinError(
            'service-branch-history-page-out-of-range',
          );
        }
        const history = yield* getServiceVersionChain({
          key: { ...this.key, serviceVersion: predecessorVersion },
        });
        const page = yield* Effect.promise(() =>
          history.getEvaluatedCommandPage({ afterIndex, maxIndex }),
        ).pipe(Effect.flatMap(readRpcEnvelope));
        return {
          rows: page.rows,
          lastIndex: Math.min(page.lastIndex, throughIndex),
        };
      }).pipe(effect => makeWorkerRpcEnvelope(effect)),
    );
  }
}
