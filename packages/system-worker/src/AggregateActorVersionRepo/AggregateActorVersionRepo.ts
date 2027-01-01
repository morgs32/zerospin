import type {
  IAggregateResourcePage,
  IAggregateResourceRequest,
} from '@zerospin/core/aggregateSession/AggregateResourceChangesSchema';
import type { IAggregateSessionSnapshot } from '@zerospin/core/aggregateSession/types';
import type { ITx } from '@zerospin/core/drizzle/types';
import { visibleModels } from '@zerospin/core/models/selectionModels';
import { System } from '@zerospin/core/system/System';
import { getByKeyOrThrow } from '@zerospin/core/utils/getByKeyOrThrow';
import { readRpcEnvelope } from '@zerospin/core/utils/readRpcEnvelope';
import {
  makeZerospinError,
  type IZerospinError,
  type IZerospinErrorJson,
} from '@zerospin/error';
import type { IRpcEnvelope } from '@zerospin/logger';
import { DurableObject, RpcTarget } from 'cloudflare:workers';
import * as Cause from 'effect/Cause';
import * as Effect from 'effect/Effect';
import * as Exit from 'effect/Exit';

import { getAggregateActorChain } from '../AggregateActorChain/getAggregateActorChain.js';
import { getAggregateChain } from '../AggregateChain/getAggregateChain.js';
import { registerSessionNode } from '../AggregateChain/requireSessionAccess.js';
import { genesisDispositionChainHash } from '../aggregateDispositionChainHash/aggregateDispositionChainHash.js';
import { applyEvaluatedCommands } from '../aggregateProjection/applyEvaluatedCommands/applyEvaluatedCommands.js';
import { evaluatedCommandsFanoutSubscriber } from '../aggregateProjection/evaluatedCommandsFanoutSubscriber/evaluatedCommandsFanoutSubscriber.js';
import { getSnapshot } from '../aggregateProjection/getSnapshot/getSnapshot.js';
import {
  makeExposedCommandOutbox,
  type IExposedCommandOutbox,
} from '../aggregateProjection/makeExposedCommandOutbox.js';
import { recordSelectionChanges } from '../aggregateProjection/recordSelectionChanges.js';
import { resolveAggregateProjectionView } from '../aggregateProjection/resolveAggregateProjectionView.js';
import type {
  IAggregateActorProjectionSnapshotRequest,
  IAggregateProjectionSubscriber,
} from '../aggregateProjection/types.js';
import type { AggregateVersionChain } from '../AggregateVersionChain/AggregateVersionChain.js';
import { getAggregateVersionRepo } from '../AggregateVersionRepo/getAggregateVersionRepo.js';
import { makeMigratableDORepo } from '../makeMigratableDORepo/makeMigratableDORepo.js';
import { makeRecoveryRegistry } from '../makeRecoveryRegistry/makeRecoveryRegistry.js';
import { makeWakeRegistry } from '../makeWakeRegistry/makeWakeRegistry.js';
import { getLocalAggregateVersionChain } from '../ownerOperations/releaseRepoNamespaces.js';
import type { IAggregateActorSessionAdmission } from '../ownerOperations/validateNativeActorSession.js';
import {
  setActorMembershipDemand,
  setActorSessionDemand,
} from '../projection/actorDemandRpc.js';
import { validateActorIdentity } from '../projection/actorProjection.js';
import { makeActorDemand } from '../projection/makeActorDemand.js';
import {
  makeActorEnrollment,
  type IActorInitializationStatus,
} from '../projection/makeActorEnrollment.js';
import { receiveProjectionPage } from '../projection/receiveProjectionPage.js';
import { registerCommandScheduleWake } from '../projection/registerCommandScheduleWake.js';
import { AggregateChains } from '../repoServices/AggregateChains.js';
import '../SystemRepo/registerRepo/systemRepoNamespaces.js';
import {
  makeWorkerRpcEnvelope,
  runWorkerInvocation,
} from '../runWorkerInvocation/runWorkerInvocation.js';
import { makePinnedReads } from '../SystemRepo/releaseUse/makePinnedReads.js';
import {
  authoredReleaseRepoRuntime,
  requireAuthoredWorkerConfig,
} from '../workerConfiguration/workerConfiguration.js';

import { aggregateActorVersionRepoMigratableDORepoConfig } from './aggregateActorVersionRepoMigratableDORepoConfig.js';
import { aggregateRepoSocket } from './aggregateRepoSocket.js';
import {
  authorizeResourceRead,
  readResourceChanges,
  resolveResourceAdmission,
} from './readResourceChanges.js';

/** Materialize the exact actor view and durably publish selected deltas to its history Chain. */
export class AggregateActorVersionRepo extends makeMigratableDORepo(
  DurableObject<Cloudflare.Env>,
  {
    repoType: 'AggregateActorVersionRepo',
    getSystemSpecHash: authoredReleaseRepoRuntime.getSystemSpecHash,
    get managedRuntime() {
      return authoredReleaseRepoRuntime.managedRuntime;
    },
    runInvocation: runWorkerInvocation,
    encodeRpcOutcome: makeWorkerRpcEnvelope,
    namespaceBinding: 'AGGREGATE_ACTOR_VERSION_REPO',
    migratableDORepoConfig: aggregateActorVersionRepoMigratableDORepoConfig,
  },
) {
  readonly recoveryRegistry = makeRecoveryRegistry(this.repoAlarms);

  readonly #pinnedReads = makePinnedReads({
    durableObjectId: this.ctx.id.toString(),
    repoName: this.name,
    repoType: 'AggregateActorVersionRepo',
    release: {
      aggregateName: this.key.aggregateName,
      aggregateVersion: this.key.aggregateVersion,
    },
  });

  async inspectPinnedReads(registrationId: string) {
    await this.activate();
    return authoredReleaseRepoRuntime.managedRuntime.runPromise(
      makeWorkerRpcEnvelope(
        Effect.sync(() => this.#pinnedReads.inspect(registrationId)),
      ),
    );
  }

  readonly #exposedCommandOutbox: IExposedCommandOutbox =
    makeExposedCommandOutbox({
      db: this.db,
      key: this.key,
      RpcTarget,
      managedRuntime: authoredReleaseRepoRuntime.managedRuntime,
      recoveryRegistry: this.recoveryRegistry,
      runInvocation: runWorkerInvocation,
      background: promise => this.ctx.waitUntil(promise),
    });

  readonly #enrollment = makeActorEnrollment({
    db: this.db,
    recoveryRegistry: this.recoveryRegistry,
    storage: this.ctx.storage,
    indexColumn: this.schema.materializationHead.aggregateIndex,
    genesis: () =>
      this.#declaredActor()?.onEvaluatedCommand
        ? genesisDispositionChainHash()
        : undefined,
    resources: Effect.gen({ self: this }, function* () {
      const system = yield* System;
      const release = yield* getByKeyOrThrow({
        record: system.aggregates[this.key.aggregateName]?.releases ?? {},
        key: this.key.aggregateVersion,
        recordKind: 'aggregate versions',
      });
      const select = yield* resolveAggregateProjectionView({
        key: this.key,
        aggregateRelease: release,
      });
      return {
        models: visibleModels(release),
        seedSelection(tx: ITx, index: number) {
          recordSelectionChanges(tx, index, {
            upserted: Effect.runSync(select(tx)),
            deleted: [],
          });
        },
      };
    }),
    actor: this.key,
    ownerRepo: getAggregateVersionRepo({ key: this.key }),
  });

  readonly #scheduleWake = registerCommandScheduleWake({
    db: () => this.db,
    key: this.key,
    hook: `actor:${this.key.actorName}`,
    wake: makeWakeRegistry(this.repoAlarms),
    caughtUp: Effect.gen({ self: this }, function* () {
      const { systemId, aggregateName, aggregateId } = this.key;
      const chain = yield* getAggregateChain({
        key: { systemId, aggregateName, aggregateId },
      });
      const { lastIndex } = yield* Effect.promise(() =>
        chain.readReplayPage({ afterIndex: 0, maxIndex: 0 }),
      ).pipe(Effect.flatMap(readRpcEnvelope));
      const through = this.#materializedIndex();
      return (
        through >=
        Math.min(lastIndex, this.#demand.withdrawalBound() ?? lastIndex)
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
        const { systemId, aggregateName, aggregateVersion, aggregateId } =
          this.key;
        const chain = yield* getAggregateChain({
          key: { systemId, aggregateName, aggregateId },
        });
        return yield* Effect.promise(() =>
          chain.admitScheduledAggregateCommand({
            ...offer,
            aggregateName,
            aggregateVersion,
            aggregateId,
          }),
        ).pipe(Effect.flatMap(readRpcEnvelope));
      }),
  });

  readonly #socket = aggregateRepoSocket({
    ctx: this.ctx,
    key: this.key,
    activate: this.activate,
    status: () => this.#enrollment.status(),
    head: () => this.#materializedCheckpoint(),
    recovery: this.recoveryRegistry,
    pinnedReads: this.#pinnedReads,
    alarms: this.repoAlarms,
    readResources: (admission, request) =>
      this.readResourceChanges(admission, request),
  });

  override fetch(request: Request) {
    return this.#socket.fetch(request);
  }

  override webSocketMessage(socket: WebSocket, message: string | ArrayBuffer) {
    return this.#socket.message(socket, message);
  }

  override webSocketClose(socket: WebSocket, code: number, reason: string) {
    return this.#socket.close(socket, code, reason);
  }

  override webSocketError(socket: WebSocket) {
    return this.#socket.close(
      socket,
      1011,
      'aggregate-session-connection-error',
    );
  }

  readonly #demand = makeActorDemand({
    storage: this.ctx.storage,
    recovery: this.recoveryRegistry,
    sessionSockets: this.#socket.active,
    declaresMembership: () => this.#declaredActor()?.membership !== undefined,
    actor: this.key,
    enrollment: this.#enrollment,
    versionChain: getLocalAggregateVersionChain({ key: this.key }),
    materializedIndex: () => this.#materializedIndex(),
    checkpoint: () => {
      const head = this.#materializedCheckpoint();
      if (!head) {
        throw new Error('Ready Actor projection is missing its checkpoint');
      }
      return {
        caughtUpThrough: head.aggregateIndex,
        dispositionChainHash: head.dispositionChainHash,
      };
    },
  });

  async setMembershipDemand(...input: [wanted: boolean, through: number]) {
    return authoredReleaseRepoRuntime.managedRuntime.runPromise(
      setActorMembershipDemand({
        input,
        actor: () => this.#declaredActor(),
        identity: this.key.identity,
        activate: this.activate,
        set: this.#demand.setMembership,
      }).pipe(makeWorkerRpcEnvelope),
    );
  }

  async setSessionDemand(
    ...input: [connectionId: string, wanted: boolean]
  ): Promise<IRpcEnvelope<void, IZerospinErrorJson>> {
    return authoredReleaseRepoRuntime.managedRuntime.runPromise(
      setActorSessionDemand({
        input,
        actor: () => this.#declaredActor(),
        identity: this.key.identity,
        activate: this.activate,
        set: this.#demand.setSession,
      }).pipe(makeWorkerRpcEnvelope),
    );
  }

  async wakeActorSchedules(): Promise<IRpcEnvelope<void, IZerospinErrorJson>> {
    await this.activate();
    return authoredReleaseRepoRuntime.managedRuntime.runPromise(
      this.#scheduleWake.pipe(makeWorkerRpcEnvelope),
    );
  }

  async getInitializationStatus(): Promise<
    IRpcEnvelope<IActorInitializationStatus, IZerospinErrorJson>
  > {
    await this.activate();
    return authoredReleaseRepoRuntime.managedRuntime.runPromise(
      makeWorkerRpcEnvelope(
        Effect.gen({ self: this }, function* () {
          if (
            this.#declaredActor()?.onEvaluatedCommand &&
            this.#demand.active()
          ) {
            yield* this.#enrollment.start();
          }
          return this.#enrollment.status();
        }),
      ),
    );
  }

  #declaredActor() {
    const system = requireAuthoredWorkerConfig().system;
    const actor =
      system.aggregates[this.key.aggregateName]?.releases[
        this.key.aggregateVersion
      ]?.actors[this.key.actorName];
    return actor?.version === this.key.actorVersion ? actor : undefined;
  }

  /** The owner release requests its declared identity, without issuing a Session. */
  async startOwnerWideActivation() {
    return authoredReleaseRepoRuntime.managedRuntime.runPromise(
      makeWorkerRpcEnvelope(
        Effect.gen({ self: this }, function* () {
          const actor = this.#declaredActor();
          if (!actor?.ownerWide) {
            return yield* makeZerospinError('actor-capability-mismatch');
          }
          yield* validateActorIdentity({ actor, identity: this.key.identity });
          yield* Effect.promise(this.activate);
          yield* this.#demand.setOwnerWide();
          yield* this.#enrollment.start();
        }),
      ),
    );
  }

  #materializedHead() {
    return this.db.select().from(this.schema.materializationHead).get();
  }

  #materializedCheckpoint() {
    const head = this.#materializedHead();
    if (!head) return null;
    return {
      aggregateIndex: head.aggregateIndex,
      dispositionChainHash: head.dispositionChainHash,
    };
  }

  #materializedIndex() {
    return this.#materializedCheckpoint()?.aggregateIndex ?? 0;
  }

  #catchupForRead(through: number) {
    if (through <= this.#materializedIndex()) return Effect.void;
    return Effect.promise(() =>
      this.actorVersionRepoFanoutSubscriber(this.key).catchup(through),
    ).pipe(
      Effect.flatMap(readRpcEnvelope),
      Effect.catchIf(
        error => error.code === 'fanout-catchup-history-missing',
        error =>
          Effect.gen({ self: this }, function* () {
            const chain = yield* getLocalAggregateVersionChain({
              key: this.key,
            });
            const { lastIndex } = yield* Effect.promise(() =>
              chain.getEvaluatedCommandPage({
                afterIndex: this.#materializedIndex(),
              }),
            ).pipe(Effect.flatMap(readRpcEnvelope));
            return yield* lastIndex < through
              ? makeZerospinError('actor-initializing')
              : Effect.fail(error);
          }),
      ),
    );
  }

  override onRepoStartup(): Effect.Effect<
    void,
    IZerospinError | IZerospinErrorJson
  > {
    return Effect.gen({ self: this }, function* () {
      this.#socket.discardDetachedAdmissions();
      if (!this.#demand.active()) return;
      if (this.#declaredActor()?.session) {
        yield* this.#enrollment.start();
      }
      if (this.#enrollment.status().status !== 'ready') return;
      if (this.#demand.legacySessionActive()) {
        yield* this.#exposedCommandOutbox.drain(this.#materializedIndex());
      }
    });
  }

  actorVersionRepoFanoutSubscriber(
    sourceKey: Parameters<typeof AggregateVersionChain.getRepo>[0]['key'],
  ): IAggregateProjectionSubscriber {
    void this.activate();
    const exit = Effect.runSyncExit(
      evaluatedCommandsFanoutSubscriber({
        db: this.db,
        key: this.key,
        sourceKey,
        RpcTarget,
        managedRuntime: authoredReleaseRepoRuntime.managedRuntime,
        encodeRpcOutcome: makeWorkerRpcEnvelope,
        receive: ({ rows }, source) =>
          this.#enrollment.requireReady().pipe(
            Effect.andThen(
              receiveProjectionPage({
                apply: this.#demand.applyPage({
                  rows,
                  index: row => row.aggregateIndex,
                  temporary: source === 'pull' && !this.#demand.active(),
                  apply: demandedRows =>
                    applyEvaluatedCommands({
                      rows: demandedRows,
                      db: this.db,
                      key: this.key,
                      publishLegacy: this.#demand.legacySessionActive(),
                    }).pipe(
                      Effect.tap(range =>
                        Effect.sync(() => {
                          if (range) this.#socket.publish(range, demandedRows);
                        }),
                      ),
                      Effect.asVoid,
                    ),
                }),
                outbox: this.#exposedCommandOutbox,
                currentIndex: () => this.#materializedIndex(),
              }),
            ),
          ),
      }),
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

  async readResourceChanges(
    admission: IAggregateActorSessionAdmission,
    request: IAggregateResourceRequest,
  ): Promise<IRpcEnvelope<IAggregateResourcePage, IZerospinErrorJson>> {
    const { managedRuntime } = authoredReleaseRepoRuntime;
    const input = await managedRuntime.runPromise(
      Effect.result(
        authorizeResourceRead({ key: this.key, admission, request }),
      ),
    );
    if (input._tag === 'Failure') {
      return managedRuntime.runPromise(
        makeWorkerRpcEnvelope(Effect.fail(input.failure)),
      );
    }
    await this.activate();
    return this.#pinnedReads.run('readResourceChanges', () =>
      managedRuntime.runPromise(
        makeWorkerRpcEnvelope(
          this.#enrollment.start().pipe(
            Effect.andThen(this.#enrollment.requireReady()),
            Effect.andThen(() =>
              this.#catchupForRead(input.success.minimumIndex),
            ),
            Effect.andThen(
              readResourceChanges({ db: this.db, input: input.success }),
            ),
          ),
        ),
      ),
    );
  }

  #withSnapshotPushProgress(
    requested: IAggregateActorProjectionSnapshotRequest,
    snapshot: IAggregateSessionSnapshot,
  ) {
    return Effect.gen({ self: this }, function* () {
      const { nodeId, aggregateSessionLock } = requested;
      if (nodeId === null || aggregateSessionLock === undefined) {
        return snapshot;
      }
      const { admission } = yield* resolveResourceAdmission({
        key: this.key,
        admission: {
          kind: 'aggregateActor',
          aggregateId: requested.aggregateId,
          aggregateName: requested.aggregateName,
          aggregateVersion: this.key.aggregateVersion,
          claims: requested.claims,
          aggregateSessionLock,
          nodeId,
        },
      });
      yield* registerSessionNode({
        session: {
          ...this.key,
          sessionName: aggregateSessionLock.sessionName,
          claims: admission.claims,
        },
        node: { nodeId, create: true },
      }).pipe(
        Effect.provideService(AggregateChains, { getRepo: getAggregateChain }),
      );
      if (snapshot.aggregateIndex === 0) return snapshot;
      const chain = yield* getLocalAggregateVersionChain({ key: this.key });
      const resolvedThrough = yield* Effect.promise(() =>
        chain.readSnapshotPushProgress({
          systemId: this.key.systemId,
          claims: admission.claims,
          aggregateSessionLock,
          nodeId,
          through: snapshot.aggregateIndex,
        }),
      ).pipe(Effect.flatMap(readRpcEnvelope));
      return { ...snapshot, resolvedThrough };
    });
  }

  async getSnapshot(
    requested: IAggregateActorProjectionSnapshotRequest,
  ): Promise<IRpcEnvelope<IAggregateSessionSnapshot, IZerospinErrorJson>> {
    await this.activate();
    return this.#pinnedReads.run('getSnapshot', () =>
      authoredReleaseRepoRuntime.managedRuntime.runPromise(
        this.#enrollment.start().pipe(
          Effect.andThen(this.#enrollment.requireReady()),
          Effect.andThen(() =>
            this.#catchupForRead(requested.initializedThrough ?? 0),
          ),
          Effect.andThen(
            getSnapshot({
              db: this.db,
              key: this.key,
              requested,
              readOwnerHead: () => {
                const head = this.#materializedHead();
                if (!head) {
                  throw new Error(
                    'Ready Actor projection is missing its checkpoint',
                  );
                }
                const {
                  aggregateIndex,
                  dispositionChainHash,
                  selectionDenied,
                } = head;
                return {
                  aggregateIndex,
                  dispositionChainHash,
                  selectionDenied,
                };
              },
            }),
          ),
          Effect.flatMap(snapshot =>
            this.#withSnapshotPushProgress(requested, snapshot),
          ),
          effect => makeWorkerRpcEnvelope(effect),
        ),
      ),
    );
  }
}
