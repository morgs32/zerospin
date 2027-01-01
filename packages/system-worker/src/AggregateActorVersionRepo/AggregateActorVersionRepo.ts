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
import { getLocalAggregateVersionChain } from '../ownerOperations/releaseRepoNamespaces.js';
import type { IAggregateActorSessionAdmission } from '../ownerOperations/validateNativeActorSession.js';
import { validateActorIdentity } from '../projection/actorProjection.js';
import { makeActorDemand } from '../projection/makeActorDemand.js';
import {
  makeActorEnrollment,
  type IActorInitializationStatus,
} from '../projection/makeActorEnrollment.js';
import { receiveProjectionPage } from '../projection/receiveProjectionPage.js';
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
import {
  authorizeResourceRead,
  readResourceChanges,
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
    actorChain: getAggregateActorChain({ key: this.key }),
    versionChain: getLocalAggregateVersionChain({ key: this.key }),
  });

  readonly #demand = makeActorDemand({
    storage: this.ctx.storage,
    recovery: this.recoveryRegistry,
    declaresMembership: () => this.#declaredActor()?.membership !== undefined,
    actor: this.key,
    enrollment: this.#enrollment,
    versionChain: getLocalAggregateVersionChain({ key: this.key }),
    materializedIndex: () => this.#materializedIndex(),
    checkpoint: () => {
      const head = this.db.select().from(this.schema.materializationHead).get();
      if (!head) {
        throw new Error('Ready Actor projection is missing its checkpoint');
      }
      return {
        caughtUpThrough: head.aggregateIndex,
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
          yield* this.#enrollment.start();
        }),
      ),
    );
  }

  #materializedIndex() {
    const table = this.schema.materializationHead;
    return this.db.select().from(table).get()?.aggregateIndex ?? 0;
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
        receive: ({ rows }) =>
          this.#enrollment.requireReady().pipe(
            Effect.andThen(
              receiveProjectionPage({
                apply: applyEvaluatedCommands({
                  rows,
                  db: this.db,
                  key: this.key,
                }).pipe(
                  effect =>
                    this.repoAlarms.commitWithRecovery(
                      Effect.suspend(this.#demand.requireDemand).pipe(
                        Effect.andThen(effect),
                      ),
                    ),
                  Effect.asVoid,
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
          this.#enrollment
            .requireReady()
            .pipe(
              Effect.andThen(
                readResourceChanges({ db: this.db, input: input.success }),
              ),
            ),
        ),
      ),
    );
  }

  async getSnapshot(
    requested: IAggregateActorProjectionSnapshotRequest,
  ): Promise<IRpcEnvelope<IAggregateSessionSnapshot, IZerospinErrorJson>> {
    await this.activate();
    return this.#pinnedReads.run('getSnapshot', () =>
      authoredReleaseRepoRuntime.managedRuntime.runPromise(
        this.#enrollment.requireReady().pipe(
          Effect.andThen(() => {
            const through = requested.initializedThrough;
            if (through === undefined || through <= this.#materializedIndex())
              return Effect.void;
            return Effect.promise(() =>
              this.actorVersionRepoFanoutSubscriber(this.key).catchup(through),
            ).pipe(Effect.flatMap(readRpcEnvelope));
          }),
          Effect.andThen(
            getSnapshot({
              db: this.db,
              key: this.key,
              requested,
              publishExposedCommandsThrough: aggregateIndex =>
                this.#exposedCommandOutbox.drain(aggregateIndex),
            }),
          ),
          effect => makeWorkerRpcEnvelope(effect),
        ),
      ),
    );
  }
}
