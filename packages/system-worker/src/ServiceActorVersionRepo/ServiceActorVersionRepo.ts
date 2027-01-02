import type { ITx } from '@zerospin/core/drizzle/types';
import { visibleModels } from '@zerospin/core/models/selectionModels';
import { resolveServiceActorVersion } from '@zerospin/core/serviceActor/getServiceActorVersion';
import type { IServiceSessionSnapshot } from '@zerospin/core/serviceSession/types';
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

import { getCurrentAcceptedSystemSpec } from '../getSystemSpec/getSystemSpec.js';
import { makeMigratableDORepo } from '../makeMigratableDORepo/makeMigratableDORepo.js';
import { makeRecoveryRegistry } from '../makeRecoveryRegistry/makeRecoveryRegistry.js';
import { makeWakeRegistry } from '../makeWakeRegistry/makeWakeRegistry.js';
import { getLocalServiceVersionChain } from '../ownerOperations/releaseRepoNamespaces.js';
import { setActorMembershipDemand } from '../projection/actorDemandRpc.js';
import { validateActorIdentity } from '../projection/actorProjection.js';
import { catchUpActorForSnapshot } from '../projection/catchUpActorForSnapshot.js';
import { makeActorDemand } from '../projection/makeActorDemand.js';
import {
  makeActorEnrollment,
  type IActorInitializationStatus,
} from '../projection/makeActorEnrollment.js';
import { registerScheduleAlarm } from '../projection/registerScheduleAlarm.js';
import {
  makeWorkerRpcEnvelope,
  runWorkerInvocation,
} from '../runWorkerInvocation/runWorkerInvocation.js';
import { getServiceChain } from '../ServiceChain/getServiceChain.js';
import '../SystemRepo/registerRepo/systemRepoNamespaces.js';
import { genesisDispositionChainHash } from '../serviceDispositionChainHash/serviceDispositionChainHash.js';
import { applyEvaluatedCommands } from '../serviceProjection/applyEvaluatedCommands.js';
import {
  captureServiceSnapshot,
  type IServiceSnapshotRequest,
} from '../serviceProjection/captureServiceSnapshot.js';
import { evaluatedCommandsFanoutSubscriber } from '../serviceProjection/evaluatedCommandsFanoutSubscriber.js';
import { readServiceResources } from '../serviceProjection/readServiceResources.js';
import { recordServiceSelectionChanges } from '../serviceProjection/recordServiceSelectionChanges.js';
import type { IServiceProjectionSubscriber } from '../serviceProjection/types.js';
import type { ServiceVersionChain } from '../ServiceVersionChain/ServiceVersionChain.js';
import { getServiceVersionRepo } from '../ServiceVersionRepo/getServiceVersionRepo.js';
import { makePinnedReads } from '../SystemRepo/releaseUse/makePinnedReads.js';
import {
  authoredReleaseRepoRuntime,
  requireAuthoredWorkerConfig,
} from '../workerConfiguration/workerConfiguration.js';

import { readResourceChanges } from './readResourceChanges.js';
import { serviceActorVersionRepoMigratableDORepoConfig } from './serviceActorVersionRepoMigratableDORepoConfig.js';
import { serviceRepoSocket } from './serviceRepoSocket.js';

/** Own the Service Actor's materialized selection, checkpoint and connected sockets. */
export class ServiceActorVersionRepo extends makeMigratableDORepo(
  DurableObject<Cloudflare.Env>,
  {
    repoType: 'ServiceActorVersionRepo',
    getSystemSpecHash: authoredReleaseRepoRuntime.getSystemSpecHash,
    get managedRuntime() {
      return authoredReleaseRepoRuntime.managedRuntime;
    },
    runInvocation: runWorkerInvocation,
    encodeRpcOutcome: makeWorkerRpcEnvelope,
    namespaceBinding: 'SERVICE_ACTOR_VERSION_REPO',
    migratableDORepoConfig: serviceActorVersionRepoMigratableDORepoConfig,
  },
) {
  readonly recoveryRegistry = makeRecoveryRegistry(this.repoAlarms);

  readonly #pinnedReads = makePinnedReads({
    release: {
      serviceName: this.key.serviceName,
      serviceVersion: this.key.serviceVersion,
    },
    repoType: 'ServiceActorVersionRepo',
    repoName: this.name,
    durableObjectId: this.ctx.id.toString(),
  });

  async inspectPinnedReads(registrationId: string) {
    await this.activate();
    return authoredReleaseRepoRuntime.managedRuntime.runPromise(
      makeWorkerRpcEnvelope(
        Effect.sync(() => this.#pinnedReads.inspect(registrationId)),
      ),
    );
  }

  readonly #enrollment = makeActorEnrollment({
    db: this.db,
    recoveryRegistry: this.recoveryRegistry,
    storage: this.ctx.storage,
    indexColumn: this.schema.materializationHead.serviceIndex,
    genesis: () =>
      this.#declaredActor()?.onEvaluatedCommand
        ? genesisDispositionChainHash()
        : undefined,
    resources: Effect.gen({ self: this }, function* () {
      const system = yield* System;
      const release = yield* getByKeyOrThrow({
        record: system.services[this.key.serviceName]?.releases ?? {},
        key: this.key.serviceVersion,
        recordKind: 'service versions',
      });
      const key = this.key;
      const actor = yield* resolveServiceActorVersion(
        { [release.version]: release },
        key,
      );
      return {
        models: visibleModels(release),
        seedSelection(tx: ITx, index: number) {
          recordServiceSelectionChanges(tx, index, {
            upserted: Effect.runSync(
              readServiceResources(tx, release, actor, key.identity),
            ),
            deleted: [],
          });
        },
      };
    }),
    ownerRepo: getServiceVersionRepo({ key: this.key }),
  });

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
      hook: `actor:${this.key.actorName}`,
      wake: makeWakeRegistry(this.repoAlarms),
      caughtUp: Effect.gen({ self: this }, function* () {
        const { systemId, serviceName } = this.key;
        const chain = yield* getServiceChain({
          key: { systemId, serviceName },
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

  readonly #socket = serviceRepoSocket({
    ctx: this.ctx,
    key: this.key,
    activate: this.activate,
    status: () => this.#enrollment.status(),
    startEnrollment: () => this.#enrollment.start(),
    head: () => this.#materializedCheckpoint(),
    recovery: this.recoveryRegistry,
    alarms: this.repoAlarms,
    pinnedReads: this.#pinnedReads,
    readResourceChanges: input =>
      Effect.suspend(() => {
        const storage = this.ctx.storage.kv;
        const name = 'service-resource-view-signing-key';
        let signingKey = storage.get<Uint8Array>(name);
        if (!signingKey) {
          signingKey = crypto.getRandomValues(new Uint8Array(32));
          storage.put(name, signingKey);
        }
        return readResourceChanges({
          db: this.db,
          key: this.key,
          input,
          signingKey,
        }).pipe(
          Effect.provideService(System, requireAuthoredWorkerConfig().system),
        );
      }),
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
    return this.#socket.close(socket, 1011, 'service-session-connection-error');
  }

  readonly #demand = makeActorDemand({
    storage: this.ctx.storage,
    recovery: this.recoveryRegistry,
    sessionSockets: this.#socket.active,
    actor: this.key,
    enrollment: this.#enrollment,
    versionChain: getLocalServiceVersionChain({ key: this.key }),
    materializedIndex: () => this.#materializedIndex(),
    checkpoint: () => {
      const head = this.db.select().from(this.schema.materializationHead).get();
      if (!head) {
        throw new Error('Ready Actor projection is missing its checkpoint');
      }
      return {
        caughtUpThrough: head.serviceIndex,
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

  async wakeActorSchedules(): Promise<IRpcEnvelope<void, IZerospinErrorJson>> {
    await this.activate();
    return authoredReleaseRepoRuntime.managedRuntime.runPromise(
      this.#scheduling.reconcile.pipe(makeWorkerRpcEnvelope),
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
      system.services[this.key.serviceName]?.releases[this.key.serviceVersion]
        ?.actors[this.key.actorName];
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

  #materializedIndex() {
    return this.#materializedCheckpoint()?.serviceIndex ?? 0;
  }

  #materializedCheckpoint() {
    const table = this.schema.materializationHead;
    const head = this.db.select().from(table).get();
    return head
      ? {
          serviceIndex: head.serviceIndex,
          dispositionChainHash: head.dispositionChainHash,
        }
      : null;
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
      yield* Effect.promise(() =>
        this.actorVersionRepoFanoutSubscriber(this.key).catchup(
          this.#demand.withdrawalBound(),
        ),
      ).pipe(Effect.flatMap(readRpcEnvelope));
    });
  }

  actorVersionRepoFanoutSubscriber(
    sourceKey: Parameters<typeof ServiceVersionChain.getRepo>[0]['key'],
  ): IServiceProjectionSubscriber {
    void this.activate();
    const exit = Effect.runSyncExit(
      evaluatedCommandsFanoutSubscriber({
        db: this.db,
        key: this.key,
        sourceKey,
        RpcTarget,
        managedRuntime: authoredReleaseRepoRuntime.managedRuntime,
        encodeRpcOutcome: makeWorkerRpcEnvelope,
        receive: ({ rows }) =>
          this.#enrollment.requireReady().pipe(
            Effect.andThen(
              this.#demand.applyPage({
                rows,
                index: row => row.serviceIndex,
                apply: demandedRows =>
                  applyEvaluatedCommands({
                    rows: demandedRows,
                    db: this.db,
                    key: this.key,
                  }).pipe(Effect.tap(this.#scheduling.projectionCommitted)),
              }),
            ),
            Effect.tap(() => Effect.sync(() => this.#socket.wake())),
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

  async getSnapshot(
    request: IServiceSnapshotRequest,
  ): Promise<IRpcEnvelope<IServiceSessionSnapshot, IZerospinErrorJson>> {
    await this.activate();
    return this.#pinnedReads.run('getSnapshot', () =>
      authoredReleaseRepoRuntime.managedRuntime.runPromise(
        Effect.gen({ self: this }, function* () {
          if (this.#declaredActor()?.onEvaluatedCommand) {
            const chain = yield* getLocalServiceVersionChain({ key: this.key });
            yield* catchUpActorForSnapshot({
              checkpoint: () => this.#materializedIndex(),
              minimumIndex: request.initializedThrough ?? 0,
              readPage: page => chain.getEvaluatedCommandPage(page),
              apply: rows =>
                applyEvaluatedCommands({
                  db: this.db,
                  key: this.key,
                  rows,
                }).pipe(this.#scheduling.commitProjection),
            });
            return;
          }
          yield* this.#enrollment.requireReady();
          const through = request.initializedThrough;
          if (through === undefined || through <= this.#materializedIndex()) {
            return Effect.void;
          }
          return Effect.promise(() =>
            this.actorVersionRepoFanoutSubscriber(this.key).catchup(through),
          ).pipe(Effect.flatMap(readRpcEnvelope));
        }).pipe(
          Effect.andThen(
            captureServiceSnapshot({
              db: this.db,
              key: this.key,
              request,
            }),
          ),
          effect => makeWorkerRpcEnvelope(effect),
        ),
      ),
    );
  }
}
