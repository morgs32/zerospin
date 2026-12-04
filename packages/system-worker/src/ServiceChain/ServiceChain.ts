import { buildCommandContinuation } from '@zerospin/core/contracts/buildCommandContinuation';
import {
  DirectSystemServiceCommandSchema,
  EncodedAgentServiceCommandSchema,
} from '@zerospin/core/contracts/CommandSchema';
import { VersionSchema } from '@zerospin/core/declaration/VersionSchema';
import { provideReleaseLayer } from '@zerospin/core/execution/provideReleaseLayer';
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

import { readActiveProducerPosition } from '../agentNodeProducer/agentNodeProducerPosition.js';
import {
  transitionAgentNodeProducerTx,
  type IAgentNodeProducerTransition,
} from '../agentNodeProducer/transitionAgentNodeProducerTx.js';
import { admitRecordedCommandFromServiceChain } from '../commandOperations/admitRecordedCommand.js';
import { makeCommandDeliveryQueue } from '../commandOperations/makeCommandDeliveryQueue.js';
import { makeExternalOperationQueue } from '../externalOperations/makeExternalOperationQueue.js';
import {
  requestExternalObservation,
  runExternalContinuation,
} from '../externalOperations/runExternalOperation.js';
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
import { bindReleaseRepo } from '../ownerOperations/bindReleaseRepoNamespace.js';
import '../SystemRepo/registerRepo/systemRepoNamespaces.js';
import {
  CommandContinuationResponseSchema,
  ExternalContinuationResponseSchema,
} from '../ownerOperations/ownerOperationSchema.js';
import { getServiceVersionChain } from '../ownerOperations/releaseRepoNamespaces.js';
import { runOwnerOperation } from '../ownerOperations/runOwnerOperation.js';
import { validateReleaseAdmission } from '../ownerOperations/validateReleaseAdmission.js';
import { ServiceVersionChains } from '../repoServices/ServiceVersionChains.js';
import type {
  IResourceBranchCursor,
  IResourceBranchPage,
} from '../resourceBranch/resourceBranch.js';
import {
  makeWorkerRpcEnvelope,
  runWorkerInvocation,
} from '../runWorkerInvocation/runWorkerInvocation.js';
import {
  prepareServiceReplayInput,
  type IServiceReplayRequest,
} from '../serviceReplayAdapter/prepareServiceReplayInput.js';
import type { IEvaluatedServiceCommand } from '../ServiceVersionChain/evaluatedServiceCommand.js';
import { getServiceVersionRepo } from '../ServiceVersionRepo/getServiceVersionRepo.js';
import { serviceVersionRepoNameUtils } from '../ServiceVersionRepo/serviceVersionRepoName.js';
import type {
  IServiceOriginalCommandReceiver,
  IServiceOriginalCommandSubscriber,
  IServiceVersionRepo,
} from '../ServiceVersionRepo/types.js';
import {
  frameworkWorkerRuntime,
  readAuthoredWorkerConfig,
  readExecutingSystemSpec,
  runWorkerPromise,
} from '../workerConfiguration/workerConfiguration.js';

import { acknowledgeServiceBranch } from './acknowledgeServiceBranch.js';
import { admitCommandContinuation } from './admitCommandContinuation.js';
import { admitDirectSystemServiceCommandTx } from './admitDirectSystemServiceCommandTx.js';
import {
  admitExternalContinuation,
  type IServiceExternalContinuation,
} from './admitExternalContinuation.js';
import { admitFromServiceNode } from './admitFromServiceNode/admitFromServiceNode.js';
import {
  admitFromAggregateChainTx,
  admitFromServiceChainTx,
} from './admitRecordedServiceCommandTx.js';
import { admitServiceAgentCommandTx } from './admitServiceAgentCommandTx.js';
import { compactServiceHistory } from './compactServiceHistory.js';
import { executeCommandsThrough } from './executeCommandsThrough/executeCommandsThrough.js';
import { executeDirectSystemCommand } from './executeDirectSystemCommand/executeDirectSystemCommand.js';
import {
  enrollRegisteredServiceReleases,
  onRepoStartup,
} from './onRepoStartup/onRepoStartup.js';
import { readPendingServiceCommand } from './readPendingServiceCommand.js';
import { readReplayCommandsPage } from './readReplayCommandsPage.js';
import { readServiceCommand } from './readServiceCommand.js';
import { readServiceCommandOccurrence } from './readServiceCommandOccurrence.js';
import { recordExternalOutcomeAndAdmitCommandTx } from './recordExternalOutcomeAndAdmitCommandTx.js';
import { recordOriginalCommandOutcomeTx } from './recordOriginalCommandOutcomeTx.js';
import { registerServiceNodeTx } from './registerServiceNodeTx.js';
import { serviceChainDbConfig } from './serviceChainDbConfig.js';
import { serviceChainMigratableDORepoConfig } from './serviceChainMigratableDORepoConfig.js';
import type { IServiceCommandOccurrence } from './types.js';

type IOriginalDeliveryNamespace = DurableObjectNamespace<
  Rpc.DurableObjectBranded & IServiceOriginalCommandReceiver
>;

interface IOriginalDeliveryWorker {
  getServiceVersionRepo(
    key: Parameters<typeof serviceVersionRepoNameUtils.makeName>[0],
  ): Promise<ReturnType<IOriginalDeliveryNamespace['getByName']>>;
}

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
  }): Promise<IRpcEnvelope<IResourceBranchPage, IZerospinErrorJson>> {
    return runWorkerPromise(
      Effect.gen({ self: this }, function* () {
        if (!Schema.is(VersionSchema)(props.serviceVersion)) {
          return yield* makeZerospinError('service-input-cursor-invalid');
        }
        const spec = yield* getSystemSpec(this.key.systemId);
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
        return yield* Effect.promise(() =>
          repo.readPage(props.cursor, readFloor),
        ).pipe(Effect.flatMap(readRpcEnvelope));
      }).pipe(effect => makeWorkerRpcEnvelope(effect)),
    );
  }

  async prepareServiceReplayInput(request: IServiceReplayRequest) {
    return runWorkerPromise(
      makeWorkerRpcEnvelope(
        prepareServiceReplayInput({
          request,
          key: this.key,
          db: this.db,
          env: this.env,
        }),
      ),
    );
  }

  readonly recoveryRegistry = makeRecoveryRegistry(this.repoAlarms);

  constructor(
    ctx: DurableObjectState,
    env: {
      SERVICE_VERSION_REPO: IOriginalDeliveryNamespace;
      ZEROSPIN_HOSTED_SERVICE_DISPATCH?: IOriginalDeliveryWorker;
      [binding: `ZEROSPIN_RELEASE_${string}`]:
        | IOriginalDeliveryWorker
        | undefined;
    } & Cloudflare.Env,
  ) {
    super(ctx, env);
    // Grant only the original-command outbox access to the release's receiver.
    this.#getOriginalCommandReceiver = bindReleaseRepo(
      'SERVICE_VERSION_REPO',
      ({ key }: Parameters<typeof getServiceVersionRepo>[0]) =>
        serviceVersionRepoNameUtils
          .makeName(key)
          .pipe(Effect.map(name => env.SERVICE_VERSION_REPO.getByName(name))),
      (bindingName, key) => env[bindingName]?.getServiceVersionRepo(key),
      key => env.ZEROSPIN_HOSTED_SERVICE_DISPATCH?.getServiceVersionRepo(key),
    );
    this.recoveryRegistry.register(
      'initializeServiceBranches',
      Effect.gen({ self: this }, function* () {
        const pending = yield* enrollRegisteredServiceReleases(
          this.db,
          this.key,
        );
        if (pending.length === 0) {
          yield* this.recoveryRegistry.release('initializeServiceBranches');
          return;
        }
        yield* this.recoveryRegistry.hold('initializeServiceBranches');
        // Opening the child lets its startup resume the resource import. Child
        // RPCs can enter this Chain while the alarm awaits startup.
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
    );
  }

  readonly #replayCommandsFanout: IFanoutQueue<
    'replayCommandsFanout',
    { systemId: string; serviceName: string; serviceVersion: number },
    IServiceCommandOccurrence,
    IZerospinError | IZerospinErrorJson
  > = makeFanoutQueue({
    RpcTarget,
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
        if (this.env.ZEROSPIN_HOSTED_SERVICE_DISPATCH) {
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
    ...(this.env.ZEROSPIN_HOSTED_SERVICE_DISPATCH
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
    readPage: page => this.#readReplayPage(page),
    openReceiver: (key, source) =>
      getServiceVersionRepo({ key }).pipe(
        Effect.flatMap(repo =>
          Effect.promise(() => repo.replayCommandsFanoutSubscriber(source)),
        ),
      ),
  });

  get replayCommandsFanout(): IFanoutQueue<
    'replayCommandsFanout',
    { systemId: string; serviceName: string; serviceVersion: number },
    IServiceCommandOccurrence,
    IZerospinError | IZerospinErrorJson
  > {
    return this.#replayCommandsFanout;
  }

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
      hasPending: () => readPendingServiceCommand(this.db) !== undefined,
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
      Disposable & Pick<IServiceOriginalCommandSubscriber, 'receive'>,
      | Effect.Error<ReturnType<typeof serviceVersionRepoNameUtils.makeName>>
      | IZerospinError<'service-original-delivery-invalid'>,
      never
    > =>
      Effect.gen({ self: this }, function* () {
        const row = rows[0];
        if (rows.length !== 1 || row === undefined) {
          return yield* makeZerospinError('service-original-delivery-invalid');
        }
        const repo = yield* this.#getOriginalCommandReceiver({
          key: {
            ...this.key,
            serviceVersion: row.serviceVersion,
          },
        });
        return yield* Effect.promise(() => repo.executeCommandSubscriber);
      }),
    afterAcknowledge: () =>
      Effect.gen({ self: this }, function* () {
        if (this.env.ZEROSPIN_HOSTED_SERVICE_DISPATCH) {
          yield* this.recoveryRegistry.hold('initializeServiceBranches');
          yield* enrollRegisteredServiceReleases(this.db, this.key);
        }
        yield* this.#replayCommandsFanout.producerLease;
        yield* this.#commandOperationQueue.producerLease;
        yield* this.#externalOperationQueue
          .reconcileRecovery()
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

  get executeCommandOutbox(): IWorkerOutboxQueue<
    'executeCommandOutbox',
    IServiceCommandOccurrence,
    readonly IEvaluatedServiceCommand[],
    IZerospinError | IZerospinErrorJson
  > {
    return this.#executeCommandOutbox;
  }

  readonly #commandOperationQueue = makeCommandDeliveryQueue({
    managedRuntime: frameworkWorkerRuntime,
    runInvocation: runWorkerInvocation,
    background: promise => this.ctx.waitUntil(promise),
    db: this.db,
    source: this.key,
    admit: delivery =>
      admitRecordedCommandFromServiceChain({ source: this.key, delivery }),
    recoveryRegistry: this.recoveryRegistry,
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
        const {
          serviceIndex: sourceIndex,
          continuationFailure,
          ...delivery
        } = Schema.decodeUnknownSync(
          serviceChainDbConfig.tables.commandOperationOutbox.codec,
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
        // The emitting command's first execution fixes its mapper across patches.
        let executionBuildId: string | undefined;
        if (
          prepared !== undefined &&
          delivery.continuationFailure === undefined &&
          Reflect.get(this.env, 'ZEROSPIN_HOSTED_SERVICE_BUILDS') === true
        ) {
          const catalog = this.env.SYSTEM_REPO.getByName('system');
          const release = {
            serviceName: this.key.serviceName,
            serviceVersion: prepared.ownerVersion,
          };
          const assigned = yield* Effect.promise(() =>
            catalog.getServiceExecutionBuild({
              ...release,
              serviceIndex: delivery.sourceIndex,
            }),
          ).pipe(Effect.flatMap(readRpcEnvelope));
          if (assigned === null) {
            const accepted = yield* Effect.promise(() =>
              catalog.readAcceptedServiceBuild(release),
            ).pipe(Effect.flatMap(readRpcEnvelope));
            if (accepted !== null) {
              return yield* makeZerospinError(
                'service-execution-build-unassigned',
              );
            }
          } else {
            executionBuildId = assigned;
          }
        }
        const continuation =
          prepared === undefined
            ? null
            : delivery.continuationFailure !== undefined
              ? { ...delivery.continuationFailure, id: prepared.id }
              : yield* runOwnerOperation({
                  env: this.env,
                  ...(executionBuildId === undefined
                    ? {}
                    : { executionBuildId }),
                  release: {
                    serviceName: this.key.serviceName,
                    serviceVersion: prepared.ownerVersion,
                  },
                  request: {
                    _tag: 'CommandContinuation',
                    recorded,
                    outcome,
                  },
                  local: Effect.gen({ self: this }, function* () {
                    const config = readAuthoredWorkerConfig();
                    const release =
                      config?.system.services[this.key.serviceName]?.releases[
                        prepared.ownerVersion
                      ];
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
                  response: CommandContinuationResponseSchema,
                });
        if (continuation !== null && continuation.id !== prepared?.id) {
          return yield* makeZerospinError('command-continuation-id-mismatch');
        }
        yield* admitCommandContinuation(this.db, {
          continuation,
          delivery,
          key: this.key,
          producerLease: this.#executeCommandOutbox.producerLease,
        }).pipe(
          Effect.ensuring(this.#executeCommandOutbox.wake().pipe(Effect.exit)),
        );
      }).pipe(Effect.scoped),
  });

  readonly #externalOperationQueue = makeExternalOperationQueue({
    recoveryRegistry: this.recoveryRegistry,
    db: this.db,
    outboxTable: this.schema.externalOperationOutbox,
    operationCodec: serviceChainDbConfig.tables.externalOperationOutbox.codec,
    recordExternalOutcomeAndAdmitCommand: (
      operation,
      externalOutcome,
      foreground,
    ) =>
      Effect.gen({ self: this }, function* () {
        return yield* recordExternalOutcomeAndAdmitCommandTx(this.db, {
          foreground,
          externalCommandId: operation.externalCommandId,
          externalOutcome,
          key: this.key,
          producerLease: this.#executeCommandOutbox.producerLease,
          build: (serviceVersion, input) => {
            const { serviceName } = this.key;
            const release =
              readAuthoredWorkerConfig()?.system.services[serviceName]
                ?.releases[serviceVersion];
            return runOwnerOperation({
              env: this.env,
              release: { serviceName, serviceVersion },
              request: input,
              local: runExternalContinuation(release, input),
              response: ExternalContinuationResponseSchema,
            });
          },
        }).pipe(
          Effect.ensuring(this.#executeCommandOutbox.wake().pipe(Effect.exit)),
        );
      }).pipe(Effect.scoped),
    request: (operation, deadline) =>
      requestExternalObservation(
        this.env,
        {
          serviceName: this.key.serviceName,
          serviceVersion: operation.serviceVersion,
        },
        operation,
        deadline,
      ),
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
        return yield* readServiceCommand(this.db, this.key, serviceIndex).pipe(
          Effect.provideService(ServiceVersionChains, {
            getRepo: getServiceVersionChain,
          }),
        );
      }).pipe(effect => makeWorkerRpcEnvelope(effect)),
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
      executeCommandsThrough({
        db: this.db,
        serviceIndex,
        executeCommandOutbox: this.#executeCommandOutbox,
      }).pipe(effect => makeWorkerRpcEnvelope(effect)),
    );
  }

  /** Establish the base and authored materializer before serving this activation. */
  override onRepoStartup() {
    return Effect.gen({ self: this }, function* () {
      yield* onRepoStartup({
        db: this.db,
        key: this.key,
        recoveryRegistry: this.recoveryRegistry,
      });
      yield* this.#externalOperationQueue.reconcileRecovery();
      yield* this.#commandOperationQueue.wake();
    });
  }

  async admitFromServiceNode(props: {
    commands: readonly unknown[];
  }): Promise<
    IRpcEnvelope<
      Effect.Success<ReturnType<typeof admitFromServiceNode>>,
      IErrorJson<
        | Effect.Error<ReturnType<typeof admitFromServiceNode>>
        | IZerospinError<'service-admission-encode-failed'>
      >
    >
  > {
    return runWorkerPromise(
      Effect.gen({ self: this }, function* () {
        const { commands } = yield* Schema.decodeUnknownEffect(
          Schema.Struct({
            commands: Schema.Array(Schema.Unknown),
          }),
        )(props).pipe(
          mapParseError({
            code: 'service-admission-encode-failed',
            prefix: 'Invalid service admission',
          }),
        );
        if (commands.length === 0) {
          return [];
        }
        yield* this.#executeCommandOutbox.producerLease;
        return yield* admitFromServiceNode({
          commands,
          db: this.db,
          key: this.key,
        }).pipe(
          Effect.ensuring(this.#executeCommandOutbox.wake().pipe(Effect.exit)),
        );
      }).pipe(Effect.scoped, effect => makeWorkerRpcEnvelope(effect)),
    );
  }

  /** Establish or verify the authenticated Node's producer binding. */
  async registerNode(props: {
    nodeId: string;
    serviceVersion: number;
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
            serviceVersion: VersionSchema,
            sessionName: Schema.NonEmptyString,
            actorName: Schema.NonEmptyString,
            actorVersion: VersionSchema,
            claims: Schema.Record(Schema.String, Schema.Unknown),
            create: Schema.Boolean,
          }),
        )(props, { onExcessProperty: 'error' });
        return yield* registerServiceNodeTx(this.db, registration);
      }).pipe(effect => makeWorkerRpcEnvelope(effect)),
    );
  }

  #validateUnrecordedCommand(
    command: Parameters<typeof admitFromAggregateChainTx>[1]['command'],
  ) {
    const table = this.schema.recordedCommandAdmissions;
    const admitted = this.db
      .select()
      .from(table)
      .where(eq(table.commandId, command.id))
      .get();
    if (admitted !== undefined) return Effect.succeed(undefined);
    if (command.serviceName !== this.key.serviceName) {
      return Effect.fail(makeZerospinError('service-command-scope-mismatch'));
    }
    return validateReleaseAdmission(command);
  }

  async admitFromAggregateChain(
    props: Omit<Parameters<typeof admitFromAggregateChainTx>[1], 'key'>,
  ) {
    return runWorkerPromise(
      Effect.gen({ self: this }, function* () {
        yield* this.#executeCommandOutbox.producerLease;
        const registered = yield* this.#validateUnrecordedCommand(
          props.command,
        );
        return yield* admitFromAggregateChainTx(
          this.db,
          {
            ...props,
            key: this.key,
          },
          registered,
        ).pipe(
          Effect.ensuring(this.#executeCommandOutbox.wake().pipe(Effect.exit)),
        );
      }).pipe(Effect.scoped, effect => makeWorkerRpcEnvelope(effect)),
    );
  }

  async admitFromServiceChain(
    props: Omit<Parameters<typeof admitFromServiceChainTx>[1], 'key'>,
  ) {
    return runWorkerPromise(
      Effect.gen({ self: this }, function* () {
        yield* this.#executeCommandOutbox.producerLease;
        const registered = yield* this.#validateUnrecordedCommand(
          props.command,
        );
        return yield* admitFromServiceChainTx(
          this.db,
          {
            ...props,
            key: this.key,
          },
          registered,
        ).pipe(
          Effect.ensuring(this.#executeCommandOutbox.wake().pipe(Effect.exit)),
        );
      }).pipe(Effect.scoped, effect => makeWorkerRpcEnvelope(effect)),
    );
  }

  transitionAgentNodeProducer(props: IAgentNodeProducerTransition) {
    return runWorkerPromise(
      transitionAgentNodeProducerTx(this.db, props).pipe(effect =>
        makeWorkerRpcEnvelope(effect),
      ),
    );
  }

  async admitFromServiceAgentNode(
    input: Omit<Parameters<typeof admitServiceAgentCommandTx>[1], 'key'>,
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
            command: EncodedAgentServiceCommandSchema,
          }),
        )(input, { onExcessProperty: 'error' }).pipe(
          mapParseError({
            code: 'service-command-producer-invalid',
            prefix: 'Invalid Service Agent push',
          }),
        );
        yield* this.#executeCommandOutbox.producerLease;
        const lastPushIndex = yield* readActiveProducerPosition(
          this.db,
          props.source.agentName,
          props.command.agentVersion,
        );
        if (props.pushIndex > lastPushIndex + 1) {
          return yield* makeZerospinError(
            'service-agent-producer-index-mismatch',
          );
        }
        const registered =
          props.pushIndex === lastPushIndex + 1
            ? yield* validateReleaseAdmission(props.command)
            : undefined;
        return yield* admitServiceAgentCommandTx(
          this.db,
          {
            ...props,
            key: this.key,
          },
          registered,
        ).pipe(
          Effect.ensuring(this.#executeCommandOutbox.wake().pipe(Effect.exit)),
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
        // A hosted catalog can add a release while this Chain remains active.
        yield* this.recoveryRegistry.hold('initializeServiceBranches');
        yield* enrollRegisteredServiceReleases(
          this.db,
          this.key,
          serviceVersion,
        );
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
        const spec = yield* getSystemSpec(this.key.systemId);
        const releases = spec.services[this.key.serviceName]?.releases ?? {};
        if (releases[serviceVersion]?.branchFrom === undefined) {
          return yield* makeZerospinError('service-branch-predecessor-missing');
        }
        yield* this.#replayCommandsFanout.producerLease;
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
        });
        yield* this.#replayCommandsFanout.wake();
      }).pipe(Effect.scoped, effect => makeWorkerRpcEnvelope(effect)),
    );
  }

  /** Allocate one fresh System invocation under the original-delivery lease. */
  async admitDirectSystemCommand(props: {
    command: typeof DirectSystemServiceCommandSchema.Type;
  }) {
    return runWorkerPromise(
      this.#admitDirectSystemCommand(props.command, false).pipe(effect =>
        makeWorkerRpcEnvelope(effect),
      ),
    );
  }

  async admitExternalContinuation(
    submission: IServiceExternalContinuation,
  ): Promise<IRpcEnvelope<{ serviceIndex: number }, IZerospinErrorJson>> {
    return runWorkerPromise(
      admitExternalContinuation({
        db: this.db,
        key: this.key,
        submission,
        producerLease: this.#executeCommandOutbox.producerLease,
        wake: () => this.#executeCommandOutbox.wake(),
        readPage: page => this.#readReplayPage(page),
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
  async executeDirectSystemCommand(props: {
    command: typeof DirectSystemServiceCommandSchema.Type;
  }) {
    return runWorkerPromise(
      executeDirectSystemCommand({
        admission: this.#admitDirectSystemCommand(props.command, true),
        db: this.db,
        key: this.key,
        executeCommandOutbox: this.#executeCommandOutbox,
        runForeground: id => this.#externalOperationQueue.runForeground(id),
        readPage: page => this.#readReplayPage(page),
      }).pipe(effect => makeWorkerRpcEnvelope(effect)),
    );
  }

  #admitDirectSystemCommand(
    input: typeof DirectSystemServiceCommandSchema.Type,
    foreground: boolean,
  ) {
    return Effect.gen({ self: this }, function* () {
      yield* this.#executeCommandOutbox.producerLease;
      const command = yield* Schema.decodeUnknownEffect(
        DirectSystemServiceCommandSchema,
      )(input, { onExcessProperty: 'error' }).pipe(
        mapParseError({
          code: 'system-command-input-invalid',
          prefix: 'Invalid direct System input',
        }),
      );
      const registered = yield* validateReleaseAdmission(command);
      return yield* admitDirectSystemServiceCommandTx(
        this.db,
        {
          command,
          foreground,
          key: this.key,
        },
        registered,
      ).pipe(
        Effect.ensuring(this.#executeCommandOutbox.wake().pipe(Effect.exit)),
      );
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
        const spec = yield* getSystemSpec(this.key.systemId, {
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
