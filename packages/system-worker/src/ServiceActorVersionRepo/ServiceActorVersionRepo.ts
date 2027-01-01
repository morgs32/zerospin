import { visibleModels } from '@zerospin/core/models/selectionModels';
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

import { makeMigratableDORepo } from '../makeMigratableDORepo/makeMigratableDORepo.js';
import { makeRecoveryRegistry } from '../makeRecoveryRegistry/makeRecoveryRegistry.js';
import { getLocalServiceVersionChain } from '../ownerOperations/releaseRepoNamespaces.js';
import { validateActorIdentity } from '../projection/actorProjection.js';
import { makeActorDemand } from '../projection/makeActorDemand.js';
import {
  makeActorEnrollment,
  type IActorInitializationStatus,
} from '../projection/makeActorEnrollment.js';
import { receiveProjectionPage } from '../projection/receiveProjectionPage.js';
import {
  makeWorkerRpcEnvelope,
  runWorkerInvocation,
} from '../runWorkerInvocation/runWorkerInvocation.js';
import '../SystemRepo/registerRepo/systemRepoNamespaces.js';
import { getServiceActorChain } from '../ServiceActorChain/getServiceActorChain.js';
import { applyEvaluatedCommands } from '../serviceProjection/applyEvaluatedCommands.js';
import {
  captureServiceSnapshot,
  type IServiceSnapshotRequest,
} from '../serviceProjection/captureServiceSnapshot.js';
import { evaluatedCommandsFanoutSubscriber } from '../serviceProjection/evaluatedCommandsFanoutSubscriber.js';
import {
  makeExposedCommandOutbox,
  type IExposedCommandOutbox,
} from '../serviceProjection/makeExposedCommandOutbox.js';
import type { IServiceProjectionSubscriber } from '../serviceProjection/types.js';
import type { ServiceVersionChain } from '../ServiceVersionChain/ServiceVersionChain.js';
import { getServiceVersionRepo } from '../ServiceVersionRepo/getServiceVersionRepo.js';
import { makePinnedReads } from '../SystemRepo/releaseUse/makePinnedReads.js';
import {
  authoredReleaseRepoRuntime,
  requireAuthoredWorkerConfig,
} from '../workerConfiguration/workerConfiguration.js';

import { serviceActorVersionRepoMigratableDORepoConfig } from './serviceActorVersionRepoMigratableDORepoConfig.js';

/** Own one service actor's resources, projection checkpoint and complete pending selected publication. */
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
    indexColumn: this.schema.materializationHead.serviceIndex,
    resources: Effect.gen({ self: this }, function* () {
      const system = yield* System;
      const release = yield* getByKeyOrThrow({
        record: system.services[this.key.serviceName]?.releases ?? {},
        key: this.key.serviceVersion,
        recordKind: 'service versions',
      });
      return { models: visibleModels(release) };
    }),
    actor: this.key,
    ownerRepo: getServiceVersionRepo({ key: this.key }),
    actorChain: getServiceActorChain({ key: this.key }),
    versionChain: getLocalServiceVersionChain({ key: this.key }),
  });

  readonly #demand = makeActorDemand({
    storage: this.ctx.storage,
    recovery: this.recoveryRegistry,
    declaresMembership: () => this.#declaredActor()?.membership !== undefined,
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

  /** Trusted owner release handoff. Membership activates projection delivery. */
  async setMembershipDemand(wanted: boolean, through: number) {
    return authoredReleaseRepoRuntime.managedRuntime.runPromise(
      makeWorkerRpcEnvelope(
        Effect.gen({ self: this }, function* () {
          const actor = this.#declaredActor();
          if (
            !actor?.membership ||
            typeof wanted !== 'boolean' ||
            !Number.isSafeInteger(through) ||
            through < 0
          ) {
            return yield* makeZerospinError('actor-capability-mismatch');
          }
          yield* validateActorIdentity({ actor, identity: this.key.identity });
          yield* Effect.promise(this.activate);
          yield* this.#demand.setMembership(wanted, through);
        }),
      ),
    );
  }

  /** Called by the Session transport after admission, and again on close. */
  async setSessionDemand(connectionId: string, wanted: boolean) {
    return authoredReleaseRepoRuntime.managedRuntime.runPromise(
      makeWorkerRpcEnvelope(
        Effect.gen({ self: this }, function* () {
          const actor = this.#declaredActor();
          if (
            !actor?.session ||
            typeof connectionId !== 'string' ||
            connectionId.length === 0 ||
            connectionId.length > 256 ||
            typeof wanted !== 'boolean'
          ) {
            return yield* makeZerospinError('actor-capability-mismatch');
          }
          yield* validateActorIdentity({ actor, identity: this.key.identity });
          yield* Effect.promise(this.activate);
          yield* this.#demand.setSession(connectionId, wanted);
        }),
      ),
    );
  }

  async getInitializationStatus(): Promise<
    IRpcEnvelope<IActorInitializationStatus, IZerospinErrorJson>
  > {
    await this.activate();
    return authoredReleaseRepoRuntime.managedRuntime.runPromise(
      makeWorkerRpcEnvelope(Effect.sync(() => this.#enrollment.status())),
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
          yield* this.#enrollment.start();
        }),
      ),
    );
  }

  #materializedIndex() {
    const table = this.schema.materializationHead;
    return this.db.select().from(table).get()?.serviceIndex ?? 0;
  }

  override onRepoStartup(): Effect.Effect<
    void,
    IZerospinError | IZerospinErrorJson
  > {
    return Effect.gen({ self: this }, function* () {
      if (!this.#demand.active()) return;
      if (this.#declaredActor()?.session) {
        yield* this.#enrollment.start();
      }
      if (this.#enrollment.status().status !== 'ready') return;
      yield* this.#exposedCommandOutbox.drain(this.#materializedIndex());
      yield* Effect.promise(() =>
        this.actorVersionRepoFanoutSubscriber(this.key).catchup(),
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
              receiveProjectionPage({
                apply: applyEvaluatedCommands({
                  rows,
                  db: this.db,
                  key: this.key,
                }).pipe(effect =>
                  this.repoAlarms.commitWithRecovery(
                    Effect.suspend(this.#demand.requireDemand).pipe(
                      Effect.andThen(effect),
                    ),
                  ),
                ),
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

  async getSnapshot(
    request: IServiceSnapshotRequest,
  ): Promise<IRpcEnvelope<IServiceSessionSnapshot, IZerospinErrorJson>> {
    await this.activate();
    return this.#pinnedReads.run('getSnapshot', () =>
      authoredReleaseRepoRuntime.managedRuntime.runPromise(
        this.#enrollment.requireReady().pipe(
          Effect.andThen(() => {
            const through = request.initializedThrough;
            if (through === undefined || through <= this.#materializedIndex())
              return Effect.void;
            return Effect.promise(() =>
              this.actorVersionRepoFanoutSubscriber(this.key).catchup(through),
            ).pipe(Effect.flatMap(readRpcEnvelope));
          }),
          Effect.andThen(
            captureServiceSnapshot({
              db: this.db,
              key: this.key,
              request,
              publishThrough: serviceIndex =>
                this.#exposedCommandOutbox.drain(serviceIndex),
            }),
          ),
          effect => makeWorkerRpcEnvelope(effect),
        ),
      ),
    );
  }
}
