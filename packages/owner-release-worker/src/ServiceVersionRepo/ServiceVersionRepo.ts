import {
  AdmittedServiceCommandSchema,
  type IExternalOperationPosition,
} from '@zerospin/core/contracts/CommandSchema';
import type { IEvaluatedServiceCommand } from '@zerospin/core/contracts/evaluatedServiceCommand';
import type { IReadQuery } from '@zerospin/core/models/reads/ReadQuerySchema';
import type { IAnyServiceRelease } from '@zerospin/core/service/types';
import { System } from '@zerospin/core/system/System';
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
import { getAggregateChain } from '@zerospin/system-worker/AggregateChain/getAggregateChain';
import {
  ExternalInvocationRead,
  type IExternalInvocationRead,
} from '@zerospin/system-worker/externalOperations/externalInvocationRead';
import { makeInvocationRunner } from '@zerospin/system-worker/externalOperations/invocationRunner';
import {
  makeServiceContinuationAcknowledgementSchema,
  ServiceExternalContinuationSchema,
  ServiceInvocation,
} from '@zerospin/system-worker/externalOperations/invocationStorage';
import {
  getCurrentAcceptedSystemSpec,
  getSystemSpec,
} from '@zerospin/system-worker/getSystemSpec/getSystemSpec';
import {
  prepareRepoStartup,
  readCommittedStorage,
  replayRepoStartup,
} from '@zerospin/system-worker/makeDORepo/makeDORepo';
import {
  type IFanoutDelivery,
  type IFanoutEnrollmentError,
  type IFanoutSubscriberRepo,
} from '@zerospin/system-worker/makeFanoutQueue/makeFanoutQueue';
import type { IFanoutSubscriberCapability } from '@zerospin/system-worker/makeFanoutSubscriber/makeFanoutSubscriber';
import { makeMigratableDORepo } from '@zerospin/system-worker/makeMigratableDORepo/makeMigratableDORepo';
import {
  makeOutboxQueue,
  type IWorkerOutboxQueue,
} from '@zerospin/system-worker/makeOutboxQueue/makeOutboxQueue';
import {
  makeOutboxSubscriber,
  type IOutboxSubscriberCapability,
} from '@zerospin/system-worker/makeOutboxSubscriber/makeOutboxSubscriber';
import { makeRecoveryRegistry } from '@zerospin/system-worker/makeRecoveryRegistry/makeRecoveryRegistry';
import { makeSelectionFanoutQueue } from '@zerospin/system-worker/makeSelectionFanoutQueue/makeSelectionFanoutQueue';
import {
  catchupSelectionReadiness,
  resolveServiceSubscription,
  subscribeServiceSelection,
  validateServiceSubscription,
} from '@zerospin/system-worker/makeSelectionFanoutQueue/selectionEnrollment';
import {
  readSelectionReadinessBound,
  SelectionStopSchema,
} from '@zerospin/system-worker/makeSelectionFanoutQueue/selectionStorage';
import { makeWakeRegistry } from '@zerospin/system-worker/makeWakeRegistry/makeWakeRegistry';
import {
  getLocalServiceActorVersionRepo,
  getLocalServiceVersionChain,
  getServiceVersionChain,
} from '@zerospin/system-worker/ownerOperations/releaseRepoNamespaces';
import { registerScheduleAlarm } from '@zerospin/system-worker/projection/registerScheduleAlarm';
import { ServiceChains } from '@zerospin/system-worker/repoServices/ServiceChains';
import { ServiceVersionChains } from '@zerospin/system-worker/repoServices/ServiceVersionChains';
import { resourcePageRequest } from '@zerospin/system-worker/resourceBranch/readResourceChangePage';
import type {
  IBranchScheduleRead,
  IResourceBranchCursor,
} from '@zerospin/system-worker/resourceBranch/resourceBranch';
import {
  makeWorkerRpcEnvelope,
  runWorkerInvocation,
} from '@zerospin/system-worker/runWorkerInvocation/runWorkerInvocation';
import { ServiceActorVersionKeySchema } from '@zerospin/system-worker/ServiceActorVersionRepo/serviceActorVersionRepoName';
import { getServiceChain } from '@zerospin/system-worker/ServiceChain/getServiceChain';
import type { IServiceCommandOccurrence } from '@zerospin/system-worker/ServiceChain/types';
import '@zerospin/system-worker/SystemRepo/registerRepo/systemRepoNamespaces';
import { captureServiceSnapshot } from '@zerospin/system-worker/serviceProjection/captureServiceSnapshot';
import { readServiceResources } from '@zerospin/system-worker/serviceProjection/readServiceResources';
import { decodeServiceEvaluatedCommandRow } from '@zerospin/system-worker/ServiceVersionChain/evaluatedServiceCommand';
import { serviceVersionRepoDbConfig } from '@zerospin/system-worker/ServiceVersionRepo/serviceVersionRepoDbConfig';
import type {
  IServiceOriginalCommandReceiver,
  IServiceVersionRepo,
} from '@zerospin/system-worker/ServiceVersionRepo/types';
import { makePinnedReads } from '@zerospin/system-worker/SystemRepo/releaseUse/makePinnedReads';
import {
  authoredReleaseRepoRuntime,
  requireAuthoredWorkerConfig,
} from '@zerospin/system-worker/workerConfiguration/workerConfiguration';
import { DurableObject, RpcTarget } from 'cloudflare:workers';
import * as Cause from 'effect/Cause';
import * as Effect from 'effect/Effect';
import * as Exit from 'effect/Exit';
import * as Schema from 'effect/Schema';
import * as Semaphore from 'effect/Semaphore';

import { makeActorDiscovery } from '../makeActorDiscovery.js';
import { prepareReleaseQuery } from '../prepareReleaseQuery.js';
import { readReleaseApi } from '../readReleaseApi.js';
import { runSessionRead } from '../runSessionRead.js';

import {
  authorizeServiceSession,
  checkServiceAccess,
  decodeServiceAccess,
  decodeServiceSession,
} from './authorizeServiceSession/authorizeServiceSession.js';
import { catchupMaterialization } from './catchupMaterialization/catchupMaterialization.js';
import { executeCommandRows } from './executeCommand/executeCommandRows.js';
import { executeServiceQuery } from './executeServiceQuery/executeServiceQuery.js';
import { initializeServiceBranch } from './initializeServiceBranch.js';
import { readEvaluatedCommand } from './readEvaluatedCommand.js';
import { readPage } from './readPage.js';
import { readServiceMaterializationHead } from './readServiceMaterializationHead.js';
import { replayCommands } from './replayCommands/replayCommands.js';
import { replayCommandsFanoutSubscriber } from './replayCommandsFanoutSubscriber/replayCommandsFanoutSubscriber.js';
import { serviceVersionRepoMigratableDORepoConfig } from './serviceVersionRepoMigratableDORepoConfig.js';

type IOriginalCommandSubscriber = IOutboxSubscriberCapability<
  'executeCommand',
  Parameters<typeof executeCommandRows>[0]['rows'][number],
  Effect.Success<ReturnType<typeof executeCommandRows>>,
  Effect.Error<ReturnType<typeof executeCommandRows>>
>;
type IOriginalCommandProgram = Effect.Effect<
  Effect.Success<ReturnType<typeof executeCommandRows>>,
  Effect.Error<ReturnType<typeof executeCommandRows>>,
  Exclude<
    Effect.Services<ReturnType<typeof executeCommandRows>>,
    ServiceChains | ServiceVersionChains
  >
>;

const serviceRebuildCompleteKey = 'service-rebuild-complete';

const ReadEvaluatedCommandInputSchema = Schema.Struct({
  serviceIndex: Schema.Number.check(
    Schema.isInt(),
    Schema.isBetween({ minimum: 1, maximum: Number.MAX_SAFE_INTEGER }),
  ),
  command: Schema.optionalKey(Schema.toType(AdmittedServiceCommandSchema)),
});

export class ServiceVersionRepo
  extends makeMigratableDORepo(DurableObject<Cloudflare.Env>, {
    repoType: 'ServiceVersionRepo',
    getSystemSpecHash: authoredReleaseRepoRuntime.getSystemSpecHash,
    get managedRuntime() {
      return authoredReleaseRepoRuntime.managedRuntime;
    },
    runInvocation: runWorkerInvocation,
    encodeRpcOutcome: makeWorkerRpcEnvelope,
    namespaceBinding: 'SERVICE_VERSION_REPO',
    migratableDORepoConfig: serviceVersionRepoMigratableDORepoConfig,
  })
  implements
    IServiceVersionRepo,
    IServiceOriginalCommandReceiver,
    IFanoutSubscriberRepo<{
      name: 'replayCommandsFanout';
    }>
{
  protected readonly builds:
    | ReadonlyMap<string, IAnyServiceRelease>
    | undefined;

  readonly recoveryRegistry = makeRecoveryRegistry(this.repoAlarms);

  readonly #scheduling = this.#registerScheduling();

  #registerScheduling() {
    return registerScheduleAlarm({
      db: () => this.db,
      designated: getCurrentAcceptedSystemSpec().pipe(
        Effect.map(
          spec =>
            spec.services[this.key.serviceName]?.scheduleDispatcher ===
            this.key.serviceVersion,
        ),
      ),
      hook: 'owner',
      wake: makeWakeRegistry(this.repoAlarms),
      caughtUp: Effect.gen({ self: this }, function* () {
        const { systemId, serviceName } = this.key;
        const chain = yield* getServiceChain({
          key: { systemId, serviceName },
        });
        const { lastIndex } = yield* Effect.promise(() =>
          chain.readReplayPage({ afterIndex: 0, maxIndex: 0 }),
        ).pipe(Effect.flatMap(readRpcEnvelope));
        return (
          readServiceMaterializationHead(this.db).serviceIndex >= lastIndex
        );
      }),
      recover: occurrence =>
        Effect.gen({ self: this }, function* () {
          const { systemId, serviceName } = this.key;
          const chain = yield* getServiceChain({
            key: { systemId, serviceName },
          });
          const admission = yield* Effect.promise(() =>
            chain.readScheduledCommandAdmission(occurrence),
          ).pipe(Effect.flatMap(readRpcEnvelope));
          return admission !== null;
        }),
      admit: offer =>
        Effect.gen({ self: this }, function* () {
          const { systemId, serviceName, serviceVersion } = this.key;
          const chain = yield* getServiceChain({
            key: { systemId, serviceName },
          });
          return yield* Effect.promise(() =>
            chain.admitScheduledServiceCommand({
              ...offer,
              serviceName,
              serviceVersion,
            }),
          ).pipe(Effect.flatMap(readRpcEnvelope));
        }),
    });
  }

  /** Reconcile local alarms for one page of the physical Actor inventory. */
  async activateScheduling(
    input: unknown,
  ): Promise<IRpcEnvelope<void, IZerospinErrorJson>> {
    return authoredReleaseRepoRuntime.managedRuntime.runPromise(
      makeWorkerRpcEnvelope(
        Effect.gen({ self: this }, function* () {
          const actorKeys = yield* Schema.decodeUnknownEffect(
            Schema.Array(Schema.toType(ServiceActorVersionKeySchema)),
          )(input, { onExcessProperty: 'error' }).pipe(
            mapParseError({
              code: 'actor-capability-mismatch',
              prefix: 'Invalid Service Actor inventory page',
            }),
          );
          for (const key of actorKeys) {
            if (
              key.systemId !== this.key.systemId ||
              key.serviceName !== this.key.serviceName ||
              key.serviceVersion !== this.key.serviceVersion
            ) {
              return yield* makeZerospinError('actor-capability-mismatch');
            }
          }
          yield* Effect.promise(this.activate);
          yield* this.#scheduling.reconcile;
          const { actors } = this.#getRelease();
          yield* Effect.forEach(
            actorKeys,
            key =>
              Effect.gen(function* () {
                const actor = Object.hasOwn(actors, key.actorName)
                  ? actors[key.actorName]
                  : undefined;
                if (
                  !actor ||
                  actor.version !== key.actorVersion ||
                  !Object.keys(actor.scheduledContracts ?? {}).length
                ) {
                  return;
                }
                const repo = yield* getLocalServiceActorVersionRepo({ key });
                yield* Effect.promise(() => repo.wakeActorSchedules()).pipe(
                  Effect.flatMap(readRpcEnvelope),
                );
              }),
            { concurrency: 8, discard: true },
          );
        }),
      ),
    );
  }

  readonly #actorDiscovery = makeActorDiscovery({
    db: this.db,
    storage: this.ctx.storage,
    recovery: this.recoveryRegistry,
    release: () => this.#getRelease(),
    head: () => readServiceMaterializationHead(this.db).serviceIndex,
    ensure: actor =>
      getLocalServiceActorVersionRepo({ key: { ...this.key, ...actor } }).pipe(
        Effect.flatMap(repo =>
          Effect.promise(() => repo.ensureDiscoveredActor()),
        ),
        Effect.flatMap(readRpcEnvelope),
      ),
  });

  readonly #pinnedReads = makePinnedReads({
    durableObjectId: this.ctx.id.toString(),
    repoName: this.name,
    repoType: 'ServiceVersionRepo',
    release: {
      serviceName: this.key.serviceName,
      serviceVersion: this.key.serviceVersion,
    },
  });

  async inspectPinnedReads(registrationId: string) {
    await this[prepareRepoStartup]();
    return authoredReleaseRepoRuntime.managedRuntime.runPromise(
      makeWorkerRpcEnvelope(
        Effect.sync(() => this.#pinnedReads.inspect(registrationId)),
      ),
    );
  }

  readonly #invocations = makeInvocationRunner({
    activate: this.activate,
    db: this.db,
    recoveryRegistry: this.recoveryRegistry,
    background: promise => this.ctx.waitUntil(promise),
    getRelease: () => this.#getRelease(),
    assignment: ServiceInvocation,
    submission: ServiceExternalContinuationSchema,
    acknowledgementSchema: makeServiceContinuationAcknowledgementSchema,
    destination: {
      serviceName: this.key.serviceName,
      serviceVersion: this.key.serviceVersion,
    },
    admit: async submission => {
      const chain = await Effect.runPromise(getServiceChain({ key: this.key }));
      return chain.admitExternalContinuation(submission);
    },
  });

  async inspectPendingInvocations() {
    await this.activate();
    return authoredReleaseRepoRuntime.managedRuntime.runPromise(
      this.#invocations.inspectPendingInvocations().pipe(makeWorkerRpcEnvelope),
    );
  }

  async inspectInvocation(position: IExternalOperationPosition) {
    return authoredReleaseRepoRuntime.managedRuntime.runPromise(
      this.#invocations.inspectInvocation(position).pipe(makeWorkerRpcEnvelope),
    );
  }

  async enqueueInvocation(input: typeof ServiceInvocation.Type) {
    return authoredReleaseRepoRuntime.managedRuntime.runPromise(
      this.#invocations.enqueueInvocation(input).pipe(makeWorkerRpcEnvelope),
    );
  }

  readonly #execution = Semaphore.makeUnsafe(1);

  readonly #selectionFanout = makeSelectionFanoutQueue({
    recoveryRegistry: this.recoveryRegistry,
    db: this.db,
    admitServiceSelection: delivery =>
      Effect.gen({ self: this }, function* () {
        const { binding } = delivery;
        const chain = yield* getAggregateChain({
          key: {
            systemId: this.key.systemId,
            aggregateName: binding.aggregateName,
            aggregateId: binding.aggregateId,
          },
        });
        return yield* Effect.promise(() =>
          chain.admitServiceSelection({ source: this.key, ...delivery }),
        ).pipe(Effect.flatMap(readRpcEnvelope));
      }),
  });

  override onRepoStartup() {
    return initializeServiceBranch(this.db, this.ctx.storage, this.key).pipe(
      Effect.provideService(ServiceChains, { getRepo: getServiceChain }),
      Effect.andThen(this.#actorDiscovery.captureInitial),
    );
  }
  readonly #serviceVersionChainOutbox: IWorkerOutboxQueue<
    'serviceVersionChainOutbox',
    IEvaluatedServiceCommand,
    void,
    IZerospinError | IZerospinErrorJson
  > = makeOutboxQueue({
    RpcTarget,
    managedRuntime: authoredReleaseRepoRuntime.managedRuntime,
    runInvocation: runWorkerInvocation,
    background: promise => this.ctx.waitUntil(promise),
    name: 'serviceVersionChainOutbox',
    db: this.db,
    recoveryRegistry: this.recoveryRegistry,
    outboxTable: this.schema.serviceVersionChainOutbox,
    indexColumnName: 'serviceIndex',
    prepare: rows =>
      Effect.forEach(rows, row =>
        serviceVersionRepoDbConfig.tables.serviceVersionChainOutbox
          .decodeRow(row)
          .pipe(
            Effect.flatMap(decodeServiceEvaluatedCommandRow),
            mapParseError({
              code: 'service-evaluated-command-invalid',
              prefix: 'Invalid pending evaluated Service command',
            }),
          ),
      ),
    subscriber: () =>
      Effect.succeed({
        receive: (
          commands: readonly IEvaluatedServiceCommand[],
        ): Promise<IRpcEnvelope<void, IZerospinErrorJson>> =>
          authoredReleaseRepoRuntime.managedRuntime.runPromise(
            Effect.gen({ self: this }, function* () {
              const chain = yield* getLocalServiceVersionChain({
                key: this.key,
              });
              return yield* Effect.promise(() =>
                chain.appendEvaluatedCommands({ commands }),
              ).pipe(Effect.flatMap(readRpcEnvelope));
            }).pipe(effect => makeWorkerRpcEnvelope(effect)),
          ),
      }),
  });

  #needsRebuild() {
    return (
      this.#getRelease().rebuildFrom !== undefined &&
      this.ctx.storage.kv.get(serviceRebuildCompleteKey) !== true
    );
  }

  override [replayRepoStartup]() {
    return Effect.gen({ self: this }, function* () {
      if (!this.#needsRebuild()) {
        return yield* catchupMaterialization({ repo: this, key: this.key });
      }
      // Later admissions belong to ordinary replay. The stable Chain can
      // check the named predecessor even across separate release Workers.
      const chain = yield* getServiceChain({ key: this.key });
      const throughIndex = yield* Effect.promise(() =>
        chain.prepareServiceRebuild({
          serviceVersion: this.key.serviceVersion,
          materializedThrough: readServiceMaterializationHead(this.db)
            .serviceIndex,
        }),
      ).pipe(Effect.flatMap(readRpcEnvelope));
      yield* catchupMaterialization({
        repo: this,
        key: this.key,
        throughIndex,
      });
      // A retry can already have the prefix locally while publication is pending.
      yield* this.#serviceVersionChainOutbox.drain(throughIndex);
      this.ctx.storage.kv.put(serviceRebuildCompleteKey, true);
    });
  }

  readonly #executeCommandSubscriber: IOriginalCommandSubscriber =
    makeOutboxSubscriber({
      RpcTarget,
      managedRuntime: authoredReleaseRepoRuntime.managedRuntime,
      encodeRpcOutcome: makeWorkerRpcEnvelope,
      name: 'executeCommand',
      receive: (
        rows: Parameters<typeof executeCommandRows>[0]['rows'],
      ): IOriginalCommandProgram =>
        executeCommandRows({
          rows,
          db: this.db,
          builds: this.builds,
          key: this.key,
          execution: this.#execution,
          captureActorDiscoveries: this.#actorDiscovery.capture,
          commitWithRecovery: this.#scheduling.commitProjection,
          replayThrough: index =>
            this.replayCommandsFanoutSubscriber(this.key).catchup(index),
        }).pipe(
          Effect.provideService(ServiceChains, {
            getRepo: getServiceChain,
          }),
          Effect.provideService(ServiceVersionChains, {
            getRepo: getServiceVersionChain,
          }),
        ),
    });

  get executeCommandSubscriber(): IOriginalCommandSubscriber {
    void this[prepareRepoStartup]();
    return this.#executeCommandSubscriber;
  }

  replayCommandsFanoutSubscriber(sourceKey: {
    systemId: string;
    serviceName: string;
  }): IFanoutSubscriberCapability<
    'replayCommandsFanout',
    IServiceCommandOccurrence,
    Effect.Error<ReturnType<typeof replayCommands>>,
    IZerospinError<'repo-key-encode-failed'>,
    IErrorJson<IZerospinError<'fanout-page-invalid'>>,
    IErrorJson<IFanoutEnrollmentError>
  > {
    void this[prepareRepoStartup]();
    const exit = Effect.runSyncExit(
      replayCommandsFanoutSubscriber({
        getCurrentIndex: () =>
          readServiceMaterializationHead(this.db).serviceIndex,
        RpcTarget,
        managedRuntime: authoredReleaseRepoRuntime.managedRuntime,
        encodeRpcOutcome: makeWorkerRpcEnvelope,
        sourceKey,
        key: this.key,
        receive: (
          {
            rows,
          }: IFanoutDelivery<
            Parameters<typeof replayCommands>[0]['rows'][number]
          >,
          source,
        ) =>
          Effect.gen({ self: this }, function* () {
            // Enrollment can skip a rebuild prefix in ordinary fanout. Pull
            // the missing positions before applying a pushed suffix.
            const first = rows[0];
            if (
              source === 'push' &&
              first !== undefined &&
              readServiceMaterializationHead(this.db).serviceIndex <
                first.serviceIndex - 1
            ) {
              yield* Effect.promise(() =>
                this.replayCommandsFanoutSubscriber(sourceKey).catchup(
                  first.serviceIndex - 1,
                ),
              ).pipe(Effect.flatMap(readRpcEnvelope));
            }
            yield* replayCommands({
              source,
              db: this.db,
              key: this.key,
              execution: this.#execution,
              captureActorDiscoveries: this.#actorDiscovery.capture,
              commitWithRecovery: this.#scheduling.commitProjection,
              rows,
            }).pipe(
              Effect.provideService(ServiceChains, {
                getRepo: getServiceChain,
              }),
              Effect.provideService(ServiceVersionChains, {
                getRepo: getServiceVersionChain,
              }),
            );
            const throughIndex = rows.at(-1)?.serviceIndex;
            // Only a push acknowledges publication to ServiceChain. A pull
            // can finish at the local materialization head.
            if (source === 'push' && throughIndex !== undefined) {
              yield* this.#serviceVersionChainOutbox.drain(throughIndex);
            }
          }),
      }).pipe(
        Effect.provideService(ServiceChains, {
          getRepo: getServiceChain,
        }),
      ),
    );
    if (Exit.isSuccess(exit)) {
      return exit.value;
    }
    for (const reason of exit.cause.reasons) {
      if (Cause.isFailReason(reason)) {
        throw reason.error;
      }
    }
    return Effect.runSync(Effect.failCause(exit.cause));
  }

  async readEvaluatedCommand(props: {
    serviceIndex: number;
    command?: IServiceCommandOccurrence;
  }): Promise<
    IRpcEnvelope<
      Effect.Success<ReturnType<typeof readEvaluatedCommand>>,
      IErrorJson<Effect.Error<ReturnType<typeof readEvaluatedCommand>>>
    >
  > {
    return authoredReleaseRepoRuntime.managedRuntime.runPromise(
      Effect.gen({ self: this }, function* () {
        const request = yield* Schema.decodeUnknownEffect(
          ReadEvaluatedCommandInputSchema,
        )(props, { onExcessProperty: 'error' }).pipe(
          mapParseError({
            code: 'service-execution-index-invalid',
            prefix: 'Invalid Service evaluation request',
          }),
        );
        if (
          request.command &&
          (request.command.origin === 'subscription' ||
            request.command.serviceIndex !== request.serviceIndex ||
            request.command.serviceVersion !== this.key.serviceVersion ||
            request.command.outcome === null)
        ) {
          return yield* makeZerospinError('service-command-identity-mismatch');
        }
        return yield* readEvaluatedCommand({
          ...request,
          db: yield* this[readCommittedStorage],
          key: this.key,
        });
      }).pipe(
        Effect.provideService(ServiceChains, {
          getRepo: getServiceChain,
        }),
        Effect.provideService(ServiceVersionChains, {
          getRepo: getServiceVersionChain,
        }),
        effect => makeWorkerRpcEnvelope(effect),
      ),
    );
  }

  async readStatelessActorSnapshot(
    ...[actor, request]: Parameters<
      IServiceVersionRepo['readStatelessActorSnapshot']
    >
  ): ReturnType<IServiceVersionRepo['readStatelessActorSnapshot']> {
    return authoredReleaseRepoRuntime.managedRuntime.runPromise(
      makeWorkerRpcEnvelope(
        Effect.gen({ self: this }, function* () {
          yield* Effect.promise(this.activate);
          return yield* captureServiceSnapshot({
            db: this.db,
            key: {
              ...this.key,
              actorName: actor.actorName,
              actorVersion: actor.actorVersion,
              identity: actor.identity,
            },
            request: { ...request, nodeId: null },
            readOwnerHead: readServiceMaterializationHead,
          });
        }),
      ),
    );
  }

  async readPage(
    cursor: IResourceBranchCursor | null,
    minimumServiceIndex?: number,
    schedule?: IBranchScheduleRead,
  ) {
    return authoredReleaseRepoRuntime.managedRuntime.runPromise(
      Effect.gen({ self: this }, function* () {
        if (
          !Schema.is(resourcePageRequest)({
            cursor,
            index: minimumServiceIndex,
            ...(schedule ? { schedule } : {}),
          })
        ) {
          return yield* makeZerospinError('service-branch-cursor-invalid');
        }
        yield* Effect.promise(this.activate);
        const system = yield* System;
        const release =
          system.services[this.key.serviceName]?.releases[
            this.key.serviceVersion
          ];
        if (!release) {
          return yield* makeZerospinError('service-version-unsupported');
        }
        const page = yield* Effect.try({
          try: () =>
            readPage(this.db, release, cursor, minimumServiceIndex, schedule),
          catch: error =>
            ensureZerospinError({ code: 'service-branch-page-failed', error }),
        });
        // Branch import verifies this checkpoint against published history. Projection
        // enrollment reads resources without a branch floor and can proceed immediately.
        if (minimumServiceIndex !== undefined && page.checkpoint !== null) {
          yield* this.#serviceVersionChainOutbox.drain(
            page.checkpoint.caughtUpThrough,
          );
        }
        return page;
      }).pipe(effect => makeWorkerRpcEnvelope(effect)),
    );
  }

  async readActorResource(
    props: Parameters<IServiceVersionRepo['readActorResource']>[0],
  ): ReturnType<IServiceVersionRepo['readActorResource']> {
    await this.activate();
    const { actorName, actorVersion, projection, modelName, id } = props;
    return this.#pinnedReads.run('readActorResource', () =>
      authoredReleaseRepoRuntime.managedRuntime.runPromise(
        Effect.gen({ self: this }, function* () {
          const system = yield* System;
          const release =
            system.services[this.key.serviceName]?.releases[
              this.key.serviceVersion
            ];
          if (!release) {
            return yield* makeZerospinError('service-version-unsupported');
          }
          const actor = release.actors[actorName];
          if (!actor || actor.version !== actorVersion) {
            return yield* makeZerospinError('actor-version-unsupported');
          }
          const selected = yield* readServiceResources(
            this.db,
            release,
            actor,
            projection,
          );
          return (
            selected.find(
              row => row.modelName === modelName && row.id === id,
            ) ?? null
          );
        }).pipe(this.#execution.withPermits(1), effect =>
          makeWorkerRpcEnvelope(effect),
        ),
      ),
    );
  }

  #getRelease() {
    const { serviceName, serviceVersion } = this.key;
    const release =
      requireAuthoredWorkerConfig().system.services[serviceName]?.releases[
        serviceVersion
      ];
    if (!release) {
      throw new Error(
        `Unknown Service release: ${serviceName}@${serviceVersion}`,
      );
    }
    return release;
  }

  async deliverCommands(
    commands: Parameters<IOriginalCommandSubscriber['receive']>[0],
  ) {
    await this.activate();
    return this.executeCommandSubscriber.receive(commands);
  }

  async replayCommands(
    delivery: Parameters<IServiceVersionRepo['replayCommands']>[0],
  ) {
    // Fanout may arrive while deployment is waiting for the rebuild prefix.
    // Finish publishing that prefix before the pushed tail can be applied.
    await (this.#needsRebuild() ? this.activate() : this[prepareRepoStartup]());
    return this.replayCommandsFanoutSubscriber(this.key).receive(delivery);
  }

  async subscribeSelection(
    props: Parameters<IServiceVersionRepo['subscribeSelection']>[0],
  ) {
    return authoredReleaseRepoRuntime.managedRuntime.runPromise(
      subscribeServiceSelection({
        subscription: props,
        kv: this.ctx.storage.kv,
        activate: () => {
          const initializationId = props.initializationId;
          return initializationId !== undefined &&
            readSelectionReadinessBound(props.binding, {
              kv: this.ctx.storage.kv,
              initializationId,
              publisherVersion: this.key.serviceVersion,
            })
            ? this[prepareRepoStartup]()
            : this.activate();
        },
        key: this.key,
        db: this.db,
        getSystemSpec,
        getRelease: () => this.#getRelease(),
        readSourceIndex: tx => readServiceMaterializationHead(tx).serviceIndex,
        commitWithRecovery: this.#scheduling.commitProjection,
      }).pipe(makeWorkerRpcEnvelope),
    );
  }

  async stopSelection(
    props: Parameters<IServiceVersionRepo['stopSelection']>[0],
  ) {
    return authoredReleaseRepoRuntime.managedRuntime.runPromise(
      Schema.decodeUnknownEffect(SelectionStopSchema)(props, {
        onExcessProperty: 'error',
      }).pipe(
        mapParseError({
          code: 'selection-binding-invalid',
          prefix: 'Invalid Service selection stop',
        }),
        Effect.flatMap(({ binding, keepStream }) => {
          const { systemId, aggregateName, aggregateVersion, aggregateId } =
            binding;
          return validateServiceSubscription({
            subscription: {
              binding,
              subscriber: {
                systemId,
                aggregateName,
                aggregateVersion,
                aggregateId,
              },
            },
            key: this.key,
            activate: this[prepareRepoStartup],
            getSystemSpec,
          }).pipe(
            Effect.flatMap(declared =>
              this.#selectionFanout.stop(
                { binding: declared, keepStream },
                tx => readServiceMaterializationHead(tx).serviceIndex,
              ),
            ),
          );
        }),
        makeWorkerRpcEnvelope,
      ),
    );
  }

  async catchupSelection(
    props: Parameters<IServiceVersionRepo['catchupSelection']>[0],
    callerLifetime?: ReadableStream<Uint8Array>,
  ) {
    return authoredReleaseRepoRuntime.managedRuntime.runPromise(
      resolveServiceSubscription({
        subscription: props,
        activate:
          props.initializationId === undefined
            ? this.activate
            : this[prepareRepoStartup],
        key: this.key,
        getSystemSpec,
      }).pipe(
        Effect.flatMap(declared =>
          Effect.gen({ self: this }, function* () {
            const bound = yield* catchupSelectionReadiness({
              kv: this.ctx.storage.kv,
              subscription: props,
              binding: declared,
              publisherVersion: this.key.serviceVersion,
            });
            return yield* this.#selectionFanout.catchup(
              declared,
              callerLifetime,
              bound,
            );
          }),
        ),
        makeWorkerRpcEnvelope,
      ),
    );
  }

  async catchupCommands(index?: number) {
    await (index === undefined || this.#needsRebuild()
      ? this.activate()
      : this[prepareRepoStartup]());
    return this.replayCommandsFanoutSubscriber(this.key).catchup(index);
  }

  async readReleaseApi(
    method: string | IExternalInvocationRead,
    input: unknown,
  ) {
    const externalInvocation =
      typeof method === 'string'
        ? undefined
        : Effect.runSync(
            Schema.decodeUnknownEffect(ExternalInvocationRead)(method, {
              onExcessProperty: 'error',
            }).pipe(
              mapParseError({
                code: 'release-api-address-invalid',
                prefix: 'Invalid external Service API read',
              }),
            ),
          );
    return readReleaseApi({
      name: typeof method === 'string' ? method : method.method,
      ...(externalInvocation && { externalInvocation }),
      input,
      prepare: this[prepareRepoStartup],
      pinnedReads: this.#pinnedReads,
      release: this.#getRelease(),
      db: this.db,
      storage: this.ctx.storage,
    });
  }

  /** Read the declared models from this version's current committed materialization. */
  async executeServiceQuery(
    query: IReadQuery,
  ): ReturnType<IServiceVersionRepo['executeServiceQuery']> {
    const prepared = prepareReleaseQuery({
      input: query,
      release: this.#getRelease(),
      code: 'service-query-execution-failed',
    });
    if (prepared._tag === 'Failure') {
      return authoredReleaseRepoRuntime.managedRuntime.runPromise(
        Effect.fail(prepared.failure).pipe(
          Effect.withSpan('ServiceVersionRepo.executeServiceQuery'),
          makeWorkerRpcEnvelope,
        ),
      );
    }
    // SystemRepo grants the exact release and instance. Reading its committed
    // materialization must not wait for a newer finalized prefix.
    await this[prepareRepoStartup]();
    return this.#pinnedReads.run('executeServiceQuery', () =>
      authoredReleaseRepoRuntime.managedRuntime.runPromise(
        executeServiceQuery({
          query: prepared.success,
          db: this.db,
          execution: this.#execution,
        }).pipe(effect => makeWorkerRpcEnvelope(effect)),
      ),
    );
  }

  async checkSessionAccess(
    props: Parameters<IServiceVersionRepo['checkSessionAccess']>[0],
  ): ReturnType<IServiceVersionRepo['checkSessionAccess']> {
    return runSessionRead({
      method: 'checkSessionAccess',
      prepare: this[prepareRepoStartup],
      pinnedReads: this.#pinnedReads,
      decode: decodeServiceAccess({
        release: this.#getRelease(),
        subject: props,
      }),
      read: subject =>
        checkServiceAccess({
          db: this.db,
          subject,
          materialization: { repo: this, key: this.key },
        }),
    });
  }

  async authorizeServiceSession(
    props: Parameters<IServiceVersionRepo['authorizeServiceSession']>[0],
  ): ReturnType<IServiceVersionRepo['authorizeServiceSession']> {
    return runSessionRead({
      method: 'authorizeServiceSession',
      prepare: this[prepareRepoStartup],
      pinnedReads: this.#pinnedReads,
      decode: decodeServiceSession({ ...this.key, request: props }),
      read: session =>
        authorizeServiceSession({
          materialization: { repo: this, key: this.key },
          systemId: this.key.systemId,
          execution: this.#execution,
          session,
          db: this.db,
        }).pipe(
          Effect.tap(result =>
            'initializedThrough' in result
              ? this.#serviceVersionChainOutbox.drain(result.initializedThrough)
              : Effect.void,
          ),
          Effect.provideService(ServiceChains, { getRepo: getServiceChain }),
        ),
    });
  }
}
