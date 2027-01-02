import {
  AdmittedAggregateCommandSchema,
  type IExternalOperationPosition,
} from '@zerospin/core/contracts/CommandSchema';
import type { IEvaluatedAggregateCommand } from '@zerospin/core/contracts/evaluatedAggregateCommand';
import { makeResourceDbConfig } from '@zerospin/core/drizzle/make/makeDbConfig/makeDbConfig';
import type { IReadQuery } from '@zerospin/core/models/reads/ReadQuerySchema';
import { OWNER_RELEASE_BINDING_PREFIX } from '@zerospin/core/system/ownerReleaseDeployment';
import { getByKeyOrThrow } from '@zerospin/core/utils/getByKeyOrThrow';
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
import { AggregateActorVersionKeySchema } from '@zerospin/system-worker/AggregateActorVersionRepo/aggregateActorVersionRepoName';
import { getAggregateChain } from '@zerospin/system-worker/AggregateChain/getAggregateChain';
import type { IAdmittedAggregateCommand } from '@zerospin/system-worker/AggregateChain/types';
import { getSnapshot } from '@zerospin/system-worker/aggregateProjection/getSnapshot/getSnapshot';
import { decodeAggregateEvaluatedCommandRow } from '@zerospin/system-worker/AggregateVersionChain/evaluatedAggregateCommand';
import { aggregateVersionRepoDbConfig } from '@zerospin/system-worker/AggregateVersionRepo/aggregateVersionRepoDbConfig';
import { aggregateVersionRepoName } from '@zerospin/system-worker/AggregateVersionRepo/aggregateVersionRepoName';
import { getAggregateVersionRepo } from '@zerospin/system-worker/AggregateVersionRepo/getAggregateVersionRepo';
import { readAggregateMaterializationHead } from '@zerospin/system-worker/AggregateVersionRepo/readAggregateMaterializationHead';
import type { IAggregateVersionRepo } from '@zerospin/system-worker/AggregateVersionRepo/types';
import { makeInvocationRunner } from '@zerospin/system-worker/externalOperations/invocationRunner';
import {
  AggregateExternalContinuationSchema,
  AggregateInvocation,
  makeAggregateContinuationAcknowledgementSchema,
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
import { makeMigratableDORepoConfig } from '@zerospin/system-worker/makeMigratableDORepo/makeMigratableDORepoConfig';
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
  resolveAggregateSubscription,
  subscribeAggregateSelection,
  validateAggregateSubscription,
} from '@zerospin/system-worker/makeSelectionFanoutQueue/selectionEnrollment';
import {
  readSelectionReadinessBound,
  SelectionStopSchema,
} from '@zerospin/system-worker/makeSelectionFanoutQueue/selectionStorage';
import { makeWakeRegistry } from '@zerospin/system-worker/makeWakeRegistry/makeWakeRegistry';
import {
  getAggregateVersionChain,
  getLocalAggregateActorVersionRepo,
  getLocalAggregateVersionChain,
} from '@zerospin/system-worker/ownerOperations/releaseRepoNamespaces';
import { registerScheduleAlarm } from '@zerospin/system-worker/projection/registerScheduleAlarm';
import { AggregateChains } from '@zerospin/system-worker/repoServices/AggregateChains';
import { AggregateVersionChains } from '@zerospin/system-worker/repoServices/AggregateVersionChains';
import { AggregateVersionRepos } from '@zerospin/system-worker/repoServices/AggregateVersionRepos';
import { resourcePageRequest } from '@zerospin/system-worker/resourceBranch/readResourceChangePage';
import type {
  IBranchScheduleRead,
  IResourceBranchCursor,
} from '@zerospin/system-worker/resourceBranch/resourceBranch';
import '@zerospin/system-worker/SystemRepo/registerRepo/systemRepoNamespaces';
import {
  makeWorkerRpcEnvelope,
  runWorkerInvocation,
} from '@zerospin/system-worker/runWorkerInvocation/runWorkerInvocation';
import { getServiceChain } from '@zerospin/system-worker/ServiceChain/getServiceChain';
import { makePinnedReads } from '@zerospin/system-worker/SystemRepo/releaseUse/makePinnedReads';
import {
  authoredReleaseRepoRuntime,
  requireAuthoredWorkerConfig,
} from '@zerospin/system-worker/workerConfiguration/workerConfiguration';
import { DurableObject, RpcTarget } from 'cloudflare:workers';
import { asc } from 'drizzle-orm';
import * as Cause from 'effect/Cause';
import * as Effect from 'effect/Effect';
import * as Exit from 'effect/Exit';
import * as Schema from 'effect/Schema';
import * as Semaphore from 'effect/Semaphore';

import { makeMembershipActivation } from '../makeMembershipActivation.js';
import { makeOwnerWideActivation } from '../makeOwnerWideActivation.js';
import { prepareReleaseQuery } from '../prepareReleaseQuery.js';
import { readReleaseApi } from '../readReleaseApi.js';
import { runSessionRead } from '../runSessionRead.js';

import {
  authorizeAggregateSession,
  decodeAggregateSession,
} from './authorizeAggregateSession/authorizeAggregateSession.js';
import { catchupMaterialization } from './catchupMaterialization/catchupMaterialization.js';
import {
  checkSessionAccess,
  decodeSessionAccess,
  prepareSessionAccess,
} from './checkSessionAccess/checkSessionAccess.js';
import { executeAggregateQuery } from './executeAggregateQuery/executeAggregateQuery.js';
import { finalizeCommandRows } from './finalizeCommand/finalizeCommandRows.js';
import { initializeAggregatePredecessor } from './initializeAggregatePredecessor.js';
import { readEvaluatedCommand } from './readEvaluatedCommand/readEvaluatedCommand.js';
import { readPage } from './readPage.js';
import type { replayCommand } from './replayCommands/replayCommand.js';
import { replayCommands } from './replayCommands/replayCommands.js';
import { replayCommandsFanoutSubscriber } from './replayCommandsFanoutSubscriber/replayCommandsFanoutSubscriber.js';

const aggregateVersionRepoMigratableDORepoConfig = makeMigratableDORepoConfig({
  migrations: [],
  ...aggregateVersionRepoName,
  /*
   * Resolve the physical Repo’s own release before opening its resources.
   * Combining model sets across versions could change this database’s schema.
   */
  dbConfig: Effect.fn('AggregateVersionRepo.dbConfig')(function* ({ key }) {
    const aggregateRegistry = yield* getByKeyOrThrow({
      record: requireAuthoredWorkerConfig().system.aggregates,
      key: key.aggregateName,
      recordKind: 'aggregates',
    });
    const aggregateRelease = yield* getByKeyOrThrow({
      record: aggregateRegistry.releases,
      key: key.aggregateVersion,
      recordKind: 'listed versions',
    });
    return makeResourceDbConfig({
      otherTables: aggregateVersionRepoDbConfig.tables,
      models: aggregateRelease.models,
      subscriptions: aggregateRelease.subscriptions,
    });
  }),
});
type IOriginalCommandSubscriber = IOutboxSubscriberCapability<
  'finalizeCommand',
  Parameters<typeof finalizeCommandRows>[0]['rows'][number],
  Effect.Success<ReturnType<typeof finalizeCommandRows>>,
  Effect.Error<ReturnType<typeof finalizeCommandRows>>
>;
type IOriginalCommandProgram = Effect.Effect<
  Effect.Success<ReturnType<typeof finalizeCommandRows>>,
  Effect.Error<ReturnType<typeof finalizeCommandRows>>,
  Exclude<
    Effect.Services<ReturnType<typeof finalizeCommandRows>>,
    AggregateChains | AggregateVersionChains
  >
>;

const ReadEvaluatedCommandInputSchema = Schema.Struct({
  aggregateIndex: Schema.Number.check(
    Schema.isInt(),
    Schema.isBetween({ minimum: 1, maximum: Number.MAX_SAFE_INTEGER }),
  ),
  command: Schema.optionalKey(Schema.toType(AdmittedAggregateCommandSchema)),
});

export class AggregateVersionRepo
  extends makeMigratableDORepo(DurableObject<Cloudflare.Env>, {
    repoType: 'AggregateVersionRepo',
    getSystemSpecHash: authoredReleaseRepoRuntime.getSystemSpecHash,
    get managedRuntime() {
      return authoredReleaseRepoRuntime.managedRuntime;
    },
    runInvocation: runWorkerInvocation,
    encodeRpcOutcome: makeWorkerRpcEnvelope,
    namespaceBinding: 'AGGREGATE_VERSION_REPO',
    migratableDORepoConfig: aggregateVersionRepoMigratableDORepoConfig,
  })
  implements
    IAggregateVersionRepo,
    IFanoutSubscriberRepo<{
      readonly name: 'replayCommandsFanout';
    }>
{
  readonly recoveryRegistry = makeRecoveryRegistry(this.repoAlarms);

  readonly #scheduling = this.#registerScheduling();

  #registerScheduling() {
    return registerScheduleAlarm({
      db: () => this.db,
      designated: getCurrentAcceptedSystemSpec().pipe(
        Effect.map(
          spec =>
            spec.aggregates[this.key.aggregateName]?.scheduleDispatcher ===
            this.key.aggregateVersion,
        ),
      ),
      hook: 'owner',
      wake: makeWakeRegistry(this.repoAlarms),
      caughtUp: Effect.gen({ self: this }, function* () {
        const { systemId, aggregateName, aggregateId } = this.key;
        const chain = yield* getAggregateChain({
          key: { systemId, aggregateName, aggregateId },
        });
        const { lastIndex } = yield* Effect.promise(() =>
          chain.readReplayPage({ afterIndex: 0, maxIndex: 0 }),
        ).pipe(Effect.flatMap(readRpcEnvelope));
        return (
          readAggregateMaterializationHead(this.db).aggregateIndex >= lastIndex
        );
      }),
      recover: occurrence =>
        Effect.gen({ self: this }, function* () {
          const { systemId, aggregateName, aggregateId } = this.key;
          const chain = yield* getAggregateChain({
            key: { systemId, aggregateName, aggregateId },
          });
          const admission = yield* Effect.promise(() =>
            chain.readScheduledCommandAdmission(occurrence),
          ).pipe(Effect.flatMap(readRpcEnvelope));
          return admission !== null;
        }),
      admit: offer =>
        Effect.gen({ self: this }, function* () {
          const { systemId, aggregateName, aggregateId, aggregateVersion } =
            this.key;
          const chain = yield* getAggregateChain({
            key: { systemId, aggregateName, aggregateId },
          });
          return yield* Effect.promise(() =>
            chain.admitScheduledAggregateCommand({
              ...offer,
              aggregateName,
              aggregateId,
              aggregateVersion,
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
            Schema.Array(Schema.toType(AggregateActorVersionKeySchema)),
          )(input, { onExcessProperty: 'error' }).pipe(
            mapParseError({
              code: 'actor-capability-mismatch',
              prefix: 'Invalid Aggregate Actor inventory page',
            }),
          );
          for (const key of actorKeys) {
            if (
              key.systemId !== this.key.systemId ||
              key.aggregateName !== this.key.aggregateName ||
              key.aggregateVersion !== this.key.aggregateVersion ||
              key.aggregateId !== this.key.aggregateId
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
                const repo = yield* getLocalAggregateActorVersionRepo({ key });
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

  readonly #membershipActivation = makeMembershipActivation({
    db: this.db,
    storage: this.ctx.storage,
    recovery: this.recoveryRegistry,
    release: () => this.#getRelease(),
    head: () => readAggregateMaterializationHead(this.db).aggregateIndex,
    setDemand: ({ member, wanted, through }) =>
      getLocalAggregateActorVersionRepo({
        key: { ...this.key, ...member },
      }).pipe(
        Effect.flatMap(repo =>
          Effect.promise(() => repo.setMembershipDemand(wanted, through)),
        ),
        Effect.flatMap(readRpcEnvelope),
      ),
  });

  readonly #armOwnerWideActivation = makeOwnerWideActivation({
    storage: this.ctx.storage,
    recovery: this.recoveryRegistry,
    actors: () => this.#getRelease().actors,
    start: actor =>
      getLocalAggregateActorVersionRepo({
        key: { ...this.key, ...actor },
      }).pipe(
        Effect.flatMap(repo =>
          Effect.promise(() => repo.startOwnerWideActivation()),
        ),
        Effect.flatMap(readRpcEnvelope),
      ),
  });

  readonly #invocations = makeInvocationRunner({
    activate: this.activate,
    db: this.db,
    recoveryRegistry: this.recoveryRegistry,
    background: promise => this.ctx.waitUntil(promise),
    getRelease: () => this.#getRelease(),
    assignment: AggregateInvocation,
    submission: AggregateExternalContinuationSchema,
    acknowledgementSchema: makeAggregateContinuationAcknowledgementSchema,
    destination: {
      aggregateName: this.key.aggregateName,
      aggregateVersion: this.key.aggregateVersion,
      aggregateId: this.key.aggregateId,
    },
    admit: async submission => {
      const chain = await Effect.runPromise(
        getAggregateChain({ key: this.key }),
      );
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

  async enqueueInvocation(input: typeof AggregateInvocation.Type) {
    return authoredReleaseRepoRuntime.managedRuntime.runPromise(
      this.#invocations.enqueueInvocation(input).pipe(makeWorkerRpcEnvelope),
    );
  }

  protected readonly prepareReplayPayload: Parameters<
    typeof replayCommand
  >[0]['prepareReplayPayload'] =
    'ZEROSPIN_OWNER_RELEASE' in this.env ||
    Object.keys(this.env).some(name =>
      name.startsWith(OWNER_RELEASE_BINDING_PREFIX),
    )
      ? async (request, signal) => {
          const chain = Effect.runSync(getAggregateChain({ key: request }));
          signal.throwIfAborted();
          return Effect.runPromise(
            readRpcEnvelope(await chain.prepareAggregateReplayAdapter(request)),
          );
        }
      : undefined;

  readonly #pinnedReads = makePinnedReads({
    durableObjectId: this.ctx.id.toString(),
    repoName: this.name,
    repoType: 'AggregateVersionRepo',
    release: {
      aggregateName: this.key.aggregateName,
      aggregateVersion: this.key.aggregateVersion,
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

  readonly #execution = Effect.runSync(Semaphore.make(1));
  readonly #aggregateVersionChainOutbox: IWorkerOutboxQueue<
    'aggregateVersionChainOutbox',
    IEvaluatedAggregateCommand,
    void,
    IZerospinError | IZerospinErrorJson
  > = makeOutboxQueue({
    RpcTarget,
    managedRuntime: authoredReleaseRepoRuntime.managedRuntime,
    runInvocation: runWorkerInvocation,
    background: promise => this.ctx.waitUntil(promise),
    name: 'aggregateVersionChainOutbox',
    db: this.db,
    recoveryRegistry: this.recoveryRegistry,
    outboxTable: this.schema.aggregateVersionChainOutbox,
    indexColumnName: 'aggregateIndex',
    prepare: rows =>
      Effect.forEach(rows, row =>
        aggregateVersionRepoDbConfig.tables.aggregateVersionChainOutbox
          .decodeRow(row)
          .pipe(
            Effect.flatMap(decodeAggregateEvaluatedCommandRow),
            mapParseError({
              code: 'aggregate-evaluated-command-invalid',
              prefix: 'Invalid pending evaluated command',
            }),
          ),
      ),
    subscriber: () =>
      Effect.succeed({
        receive: (
          commands: readonly IEvaluatedAggregateCommand[],
        ): Promise<IRpcEnvelope<void, IZerospinErrorJson>> =>
          authoredReleaseRepoRuntime.managedRuntime.runPromise(
            Effect.gen({ self: this }, function* () {
              const chain = yield* getLocalAggregateVersionChain({
                key: this.key,
              });
              return yield* Effect.promise(() =>
                chain.appendEvaluatedCommands({ commands }),
              ).pipe(Effect.flatMap(readRpcEnvelope));
            }).pipe(effect => makeWorkerRpcEnvelope(effect)),
          ),
      }),
  });

  /** Receive admitted rows through a source-bound fanout subscriber capability. */
  replayCommandsFanoutSubscriber(sourceKey: {
    systemId: string;
    aggregateId: string;
    aggregateName: string;
  }): IFanoutSubscriberCapability<
    'replayCommandsFanout',
    IAdmittedAggregateCommand,
    Effect.Error<ReturnType<typeof replayCommand>>,
    IZerospinError<'repo-key-encode-failed'>,
    IErrorJson<IZerospinError<'fanout-page-invalid'>>,
    IErrorJson<IFanoutEnrollmentError>
  > {
    void this[prepareRepoStartup]();
    const exit = Effect.runSyncExit(
      replayCommandsFanoutSubscriber({
        getCurrentIndex: () => {
          const materialized = readAggregateMaterializationHead(
            this.db,
          ).aggregateIndex;
          // Catch-up must retry an unpublished prefix even after resources commit.
          // AggregateChain can compact as soon as it receives this acknowledgement.
          const pending = this.db
            .select({
              aggregateIndex:
                this.schema.aggregateVersionChainOutbox.aggregateIndex,
            })
            .from(this.schema.aggregateVersionChainOutbox)
            .orderBy(
              asc(this.schema.aggregateVersionChainOutbox.aggregateIndex),
            )
            .limit(1)
            .get();
          return pending === undefined
            ? materialized
            : Math.min(materialized, pending.aggregateIndex - 1);
        },
        RpcTarget,
        managedRuntime: authoredReleaseRepoRuntime.managedRuntime,
        encodeRpcOutcome: makeWorkerRpcEnvelope,
        sourceKey,
        key: this.key,
        receive: (
          { rows }: IFanoutDelivery<IAdmittedAggregateCommand>,
          source,
        ) =>
          Effect.gen({ self: this }, function* () {
            yield* replayCommands({
              source,
              selectionFanout: this.#selectionFanout,
              rows,
              db: this.db,
              key: this.key,
              execution: this.#execution,
              captureMemberships: this.#membershipActivation.capture,
              commitWithRecovery: this.#scheduling.commitProjection,
              prepareReplayPayload: this.prepareReplayPayload,
            }).pipe(
              Effect.provideService(AggregateChains, {
                getRepo: getAggregateChain,
              }),
              Effect.provideService(AggregateVersionChains, {
                getRepo: getAggregateVersionChain,
              }),
            );
            const throughIndex = rows.at(-1)?.aggregateIndex;
            // AggregateChain compacts only after replay has reached the VersionChain.
            if (throughIndex !== undefined) {
              yield* this.#aggregateVersionChainOutbox.drain(throughIndex);
            }
          }),
      }).pipe(
        Effect.provideService(AggregateChains, {
          getRepo: getAggregateChain,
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

  readonly #selectionFanout = makeSelectionFanoutQueue({
    recoveryRegistry: this.recoveryRegistry,
    db: this.db,
    admitAggregateSelection: delivery =>
      Effect.gen({ self: this }, function* () {
        const { binding } = delivery;
        const chain = yield* getServiceChain({
          key: {
            systemId: this.key.systemId,
            serviceName: binding.serviceName,
          },
        });
        return yield* Effect.promise(() =>
          chain.admitAggregateSelection({ source: this.key, ...delivery }),
        ).pipe(Effect.flatMap(readRpcEnvelope));
      }),
  });

  /** Initialize the predecessor before any replay can update this release. */
  override onRepoStartup() {
    return Effect.gen({ self: this }, function* () {
      const aggregateRelease = this.#getRelease();
      if (
        aggregateRelease.branchFrom !== undefined ||
        aggregateRelease.rebuildFrom !== undefined
      ) {
        yield* initializeAggregatePredecessor({
          storage: this.ctx.storage,
          db: this.db,
          key: this.key,
          aggregateRelease,
          execution: this.#execution,
          captureMemberships: this.#membershipActivation.capture,
          commitWithRecovery: this.#scheduling.commitProjection,
          prepareReplayPayload: this.prepareReplayPayload,
          publishThrough: index =>
            this.#aggregateVersionChainOutbox.drain(index),
        }).pipe(
          Effect.provideService(AggregateChains, {
            getRepo: getAggregateChain,
          }),
          Effect.provideService(AggregateVersionChains, {
            getRepo: getAggregateVersionChain,
          }),
        );
      }
    }).pipe(
      Effect.andThen(this.#armOwnerWideActivation),
      Effect.andThen(this.#membershipActivation.arm),
      Effect.scoped,
    );
  }

  override [replayRepoStartup]() {
    return catchupMaterialization({ repo: this, key: this.key });
  }

  readonly #finalizeCommandSubscriber: IOriginalCommandSubscriber =
    makeOutboxSubscriber({
      RpcTarget,
      managedRuntime: authoredReleaseRepoRuntime.managedRuntime,
      encodeRpcOutcome: makeWorkerRpcEnvelope,
      name: 'finalizeCommand',
      receive: (
        rows: Parameters<typeof finalizeCommandRows>[0]['rows'],
      ): IOriginalCommandProgram =>
        finalizeCommandRows({
          rows,
          db: this.db,
          key: this.key,
          execution: this.#execution,
          captureMemberships: this.#membershipActivation.capture,
          commitWithRecovery: this.#scheduling.commitProjection,
          replayThrough: index =>
            this.replayCommandsFanoutSubscriber(this.key).catchup(index),
        }).pipe(
          Effect.provideService(AggregateChains, {
            getRepo: getAggregateChain,
          }),
          Effect.provideService(AggregateVersionChains, {
            getRepo: getAggregateVersionChain,
          }),
        ),
    });

  get finalizeCommandSubscriber(): IOriginalCommandSubscriber {
    void this[prepareRepoStartup]();
    return this.#finalizeCommandSubscriber;
  }

  /** Recover this release's evaluation without advancing execution or replay. */
  async readEvaluatedCommand(props: {
    aggregateIndex: number;
    command?: IAdmittedAggregateCommand;
  }): Promise<IRpcEnvelope<IEvaluatedAggregateCommand, IZerospinErrorJson>> {
    return authoredReleaseRepoRuntime.managedRuntime.runPromise(
      Effect.gen({ self: this }, function* () {
        const request = yield* Schema.decodeUnknownEffect(
          ReadEvaluatedCommandInputSchema,
        )(props, { onExcessProperty: 'error' }).pipe(
          mapParseError({
            code: 'aggregate-execution-index-invalid',
            prefix: 'Invalid Aggregate evaluation request',
          }),
        );
        if (
          request.command &&
          (request.command.origin === 'subscription' ||
            request.command.aggregateIndex !== request.aggregateIndex ||
            request.command.aggregateVersion !== this.key.aggregateVersion ||
            request.command.outcome === null)
        ) {
          return yield* makeZerospinError(
            'aggregate-command-identity-mismatch',
          );
        }
        return yield* readEvaluatedCommand({
          ...request,
          db: yield* this[readCommittedStorage],
          key: this.key,
        });
      }).pipe(
        Effect.provideService(AggregateVersionChains, {
          getRepo: getAggregateVersionChain,
        }),
        Effect.provideService(AggregateChains, {
          getRepo: getAggregateChain,
        }),
        effect => makeWorkerRpcEnvelope(effect),
      ),
    );
  }

  async readStatelessActorSnapshot(
    ...[actor, requested]: Parameters<
      IAggregateVersionRepo['readStatelessActorSnapshot']
    >
  ): ReturnType<IAggregateVersionRepo['readStatelessActorSnapshot']> {
    return authoredReleaseRepoRuntime.managedRuntime.runPromise(
      makeWorkerRpcEnvelope(
        Effect.gen({ self: this }, function* () {
          yield* Effect.promise(this.activate);
          return yield* getSnapshot({
            db: this.db,
            key: {
              ...this.key,
              actorName: actor.actorName,
              actorVersion: actor.actorVersion,
              identity: actor.identity,
            },
            requested: { ...requested, nodeId: null },
            readOwnerHead: readAggregateMaterializationHead,
          });
        }),
      ),
    );
  }

  async readPage(
    cursor: IResourceBranchCursor | null,
    minimumAggregateIndex?: number,
    schedule?: IBranchScheduleRead,
  ) {
    return authoredReleaseRepoRuntime.managedRuntime.runPromise(
      Effect.gen({ self: this }, function* () {
        if (
          !Schema.is(resourcePageRequest)({
            cursor,
            index: minimumAggregateIndex,
            ...(schedule ? { schedule } : {}),
          })
        ) {
          return yield* makeZerospinError('aggregate-branch-cursor-invalid');
        }
        yield* Effect.promise(this.activate);
        const release =
          requireAuthoredWorkerConfig().system.aggregates[
            this.key.aggregateName
          ]?.releases[this.key.aggregateVersion];
        if (!release) {
          return yield* makeZerospinError('aggregate-version-unsupported');
        }
        const page = yield* Effect.try({
          try: () =>
            readPage(this.db, release, cursor, minimumAggregateIndex, schedule),
          catch: error =>
            ensureZerospinError({
              code: 'aggregate-branch-page-failed',
              error,
            }),
        });
        // Branch import verifies this checkpoint against published history. Projection
        // enrollment reads resources without a branch floor and can proceed immediately.
        if (minimumAggregateIndex !== undefined && page.checkpoint !== null) {
          yield* this.#aggregateVersionChainOutbox.drain(
            page.checkpoint.caughtUpThrough,
          );
        }
        return page;
      }).pipe(effect => makeWorkerRpcEnvelope(effect)),
    );
  }

  #getRelease() {
    const { aggregateName, aggregateVersion } = this.key;
    const release =
      requireAuthoredWorkerConfig().system.aggregates[aggregateName]?.releases[
        aggregateVersion
      ];
    if (!release) {
      throw new Error(
        `Unknown Aggregate release: ${aggregateName}@${aggregateVersion}`,
      );
    }
    return release;
  }

  async deliverCommands(
    commands: Parameters<IOriginalCommandSubscriber['receive']>[0],
  ) {
    await this.activate();
    return this.finalizeCommandSubscriber.receive(commands);
  }

  async replayCommands(
    delivery: Parameters<IAggregateVersionRepo['replayCommands']>[0],
  ) {
    await this[prepareRepoStartup]();
    return this.replayCommandsFanoutSubscriber(this.key).receive(delivery);
  }

  async subscribeSelection(
    props: Parameters<IAggregateVersionRepo['subscribeSelection']>[0],
  ) {
    return authoredReleaseRepoRuntime.managedRuntime.runPromise(
      subscribeAggregateSelection({
        subscription: props,
        kv: this.ctx.storage.kv,
        getRelease: () => this.#getRelease(),
        readSourceIndex: tx =>
          readAggregateMaterializationHead(tx).aggregateIndex,
        activate: () => {
          const initializationId = props.initializationId;
          return initializationId !== undefined &&
            readSelectionReadinessBound(props.binding, {
              kv: this.ctx.storage.kv,
              initializationId,
              publisherVersion: this.key.aggregateVersion,
            })
            ? this[prepareRepoStartup]()
            : this.activate();
        },
        key: this.key,
        db: this.db,
        getSystemSpec,
        commitWithRecovery: this.#scheduling.commitProjection,
      }).pipe(makeWorkerRpcEnvelope),
    );
  }

  async stopSelection(
    props: Parameters<IAggregateVersionRepo['stopSelection']>[0],
  ) {
    return authoredReleaseRepoRuntime.managedRuntime.runPromise(
      Schema.decodeUnknownEffect(SelectionStopSchema)(props, {
        onExcessProperty: 'error',
      }).pipe(
        mapParseError({
          code: 'selection-binding-invalid',
          prefix: 'Invalid Aggregate selection stop',
        }),
        Effect.flatMap(({ binding, keepStream }) => {
          const { systemId, serviceName, serviceVersion } = binding;
          return validateAggregateSubscription({
            subscription: {
              binding,
              subscriber: {
                systemId,
                serviceName,
                serviceVersion,
              },
            },
            key: this.key,
            activate: this[prepareRepoStartup],
            getSystemSpec,
          }).pipe(
            Effect.flatMap(declared =>
              this.#selectionFanout.stop(
                { binding: declared, keepStream },
                tx => readAggregateMaterializationHead(tx).aggregateIndex,
              ),
            ),
          );
        }),
        makeWorkerRpcEnvelope,
      ),
    );
  }

  async catchupSelection(
    props: Parameters<IAggregateVersionRepo['catchupSelection']>[0],
    callerLifetime?: ReadableStream<Uint8Array>,
  ) {
    return authoredReleaseRepoRuntime.managedRuntime.runPromise(
      resolveAggregateSubscription({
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
              publisherVersion: this.key.aggregateVersion,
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
    await (index === undefined ? this.activate() : this[prepareRepoStartup]());
    return this.replayCommandsFanoutSubscriber(this.key).catchup(index);
  }

  /** Named access reads catch up through a finalized prefix inside the pin. */
  async readReleaseApi(
    method: string,
    input: unknown,
    freshness?: 'finalized',
  ) {
    if (freshness !== undefined) {
      Effect.runSync(
        Schema.decodeUnknownEffect(Schema.Literal('finalized'))(freshness).pipe(
          mapParseError({
            code: 'aggregate-api-read-mode-invalid',
            prefix: 'Invalid Aggregate API read mode',
          }),
        ),
      );
    }
    return readReleaseApi({
      name: method,
      input,
      prepare: this[prepareRepoStartup],
      pinnedReads: this.#pinnedReads,
      catchup:
        freshness === 'finalized'
          ? catchupMaterialization({ repo: this, key: this.key })
          : undefined,
      release: this.#getRelease(),
      db: this.db,
      storage: this.ctx.storage,
    });
  }

  /** Read the declared models from this version's current committed materialization. */
  async executeAggregateQuery(
    query: IReadQuery,
  ): ReturnType<IAggregateVersionRepo['executeAggregateQuery']> {
    const prepared = prepareReleaseQuery({
      input: query,
      release: this.#getRelease(),
      code: 'aggregate-query-execution-failed',
    });
    if (prepared._tag === 'Failure') {
      return authoredReleaseRepoRuntime.managedRuntime.runPromise(
        Effect.fail(prepared.failure).pipe(
          Effect.withSpan('AggregateVersionRepo.executeAggregateQuery'),
          makeWorkerRpcEnvelope,
        ),
      );
    }
    // SystemRepo grants the exact release and instance. Reading its committed
    // materialization must not wait for a newer finalized prefix.
    await this[prepareRepoStartup]();
    return this.#pinnedReads.run('executeAggregateQuery', () =>
      authoredReleaseRepoRuntime.managedRuntime.runPromise(
        executeAggregateQuery({
          query: prepared.success,
          db: this.db,
          execution: this.#execution,
        }).pipe(effect => makeWorkerRpcEnvelope(effect)),
      ),
    );
  }

  /** Pull one fixed finalized prefix before evaluating access, without forcing pending originals. */
  async checkSessionAccess(
    props: Parameters<IAggregateVersionRepo['checkSessionAccess']>[0],
  ): ReturnType<IAggregateVersionRepo['checkSessionAccess']> {
    return runSessionRead({
      method: 'checkSessionAccess',
      prepare: this[prepareRepoStartup],
      pinnedReads: this.#pinnedReads,
      decode: decodeSessionAccess({
        aggregateRelease: this.#getRelease(),
        aggregateId: this.key.aggregateId,
        subject: props,
      }),
      read: subject =>
        checkSessionAccess({ repo: this, key: this.key, db: this.db, subject }),
    });
  }

  async authorizeAggregateSession(
    props: Parameters<IAggregateVersionRepo['authorizeAggregateSession']>[0],
  ): ReturnType<IAggregateVersionRepo['authorizeAggregateSession']> {
    return runSessionRead({
      method: 'authorizeAggregateSession',
      prepare: this[prepareRepoStartup],
      pinnedReads: this.#pinnedReads,
      decode: decodeAggregateSession({ ...this.key, request: props }),
      read: session =>
        prepareSessionAccess({ repo: this, key: this.key }).pipe(
          Effect.andThen(
            authorizeAggregateSession({
              session,
              db: this.db,
              systemId: this.key.systemId,
            }),
          ),
          Effect.tap(result =>
            'initializedThrough' in result
              ? this.#aggregateVersionChainOutbox.drain(
                  result.initializedThrough,
                )
              : Effect.void,
          ),
          Effect.provideService(AggregateVersionChains, {
            getRepo: getAggregateVersionChain,
          }),
          Effect.provideService(AggregateChains, {
            getRepo: getAggregateChain,
          }),
          Effect.provideService(AggregateVersionRepos, {
            getRepo: getAggregateVersionRepo,
          }),
        ),
    });
  }
}
