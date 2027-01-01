import { makeTx } from '@zerospin/core/drizzle/make/makeTx';
import type { IDb, ITx } from '@zerospin/core/drizzle/types';
import { getDeclaredOwnerRelease } from '@zerospin/core/system/getReleaseDependencies';
import type { IOwnerRelease } from '@zerospin/core/system/ownerReleaseDeployment';
import { readRpcEnvelope } from '@zerospin/core/utils/readRpcEnvelope';
import { makeZerospinError } from '@zerospin/error';
import * as Effect from 'effect/Effect';

import { getAggregateVersionRepo } from '../../AggregateVersionRepo/getAggregateVersionRepo.js';
import type { IRecoveryRegistry } from '../../makeRecoveryRegistry/makeRecoveryRegistry.js';
import type { ISelectionStop } from '../../makeSelectionFanoutQueue/selectionStorage.js';
import { getServiceVersionRepo } from '../../ServiceVersionRepo/getServiceVersionRepo.js';
import { getAcceptedSystemSpec } from '../getAcceptedSystemSpec/getAcceptedSystemSpec.js';
import {
  reconcileReleaseUse,
  type IReleaseUseBlocker,
} from '../releaseUse/reconcileReleaseUse.js';
import {
  registeredReleaseUses,
  releaseUseKey,
  type IReleaseUseRegistration,
} from '../releaseUse/releaseUse.js';
import type { systemRepoDbConfig } from '../systemRepoDbConfig.js';

import { isScheduleDispatcher } from './isScheduleDispatcher.js';
import {
  readExecutableReleaseDependencies,
  type IExecutableReleaseDependency,
} from './readExecutableReleaseDependencies.js';
import {
  isReleaseRetired,
  markReleaseRetired,
  pendingReleaseRetirementKey,
} from './retiredRelease.js';
import {
  acknowledgeSelectionStop,
  canDispatchSelectionStop,
  readPendingReleaseRetirements,
  readSelectionStops,
  type IPendingReleaseRetirement,
} from './selectionRetirement.js';

export type IReleaseRetirementBlocker =
  | IReleaseUseBlocker
  | IExecutableReleaseDependency
  | { status: 'schedule-dispatcher' }
  | { status: 'selection-stop-pending'; binding: ISelectionStop['binding'] };

export type IReleaseRetirementResult =
  | { status: 'retired'; release: IOwnerRelease }
  | {
      status: 'blocked';
      release: IOwnerRelease;
      blockers: IReleaseRetirementBlocker[];
    };

const decideRetirementTx = makeTx('SystemRepo.decideRetirementTx')(function* (
  tx: ITx<typeof systemRepoDbConfig>,
  kv: SyncKvStorage,
  release: IOwnerRelease,
  observations: ReadonlyMap<string, IReleaseUseBlocker>,
): Effect.fn.Return<
  IReleaseRetirementResult | { uninspected: IReleaseUseRegistration[] },
  | Effect.Error<ReturnType<typeof readExecutableReleaseDependencies>>
  | Effect.Error<ReturnType<typeof getAcceptedSystemSpec>>
> {
  if (isReleaseRetired(kv, release)) return { status: 'retired', release };
  const current = yield* getAcceptedSystemSpec({
    db: tx,
    selection: undefined,
  });
  if (isScheduleDispatcher(current, release)) {
    return {
      status: 'blocked',
      release,
      blockers: [{ status: 'schedule-dispatcher' }],
    };
  }
  const uninspected: IReleaseUseRegistration[] = [];
  const uses: IReleaseUseBlocker[] = [];
  for (const registration of registeredReleaseUses(kv, release)) {
    const observed = observations.get(releaseUseKey(registration));
    if (observed) uses.push(observed);
    else uninspected.push(registration);
  }
  if (uninspected.length) return { uninspected };
  const dependencies = yield* readExecutableReleaseDependencies(
    tx,
    kv,
    release,
  );
  const retirementKey = pendingReleaseRetirementKey(release);
  const pending = kv.get<IPendingReleaseRetirement>(retirementKey);
  const stops =
    pending?.stops.map(({ binding }) => ({
      status: 'selection-stop-pending' as const,
      binding,
    })) ?? [];
  const blockers = [...dependencies, ...uses, ...stops];
  if (blockers.length) return { status: 'blocked', release, blockers };
  markReleaseRetired(kv, release);
  if (pending) kv.delete(retirementKey);
  return { status: 'retired', release };
});

const fenceSelectionConsumer = makeTx('SystemRepo.fenceSelectionConsumer')(
  function* (
    tx: ITx<typeof systemRepoDbConfig>,
    kv: SyncKvStorage,
    release: IOwnerRelease,
  ) {
    const key = pendingReleaseRetirementKey(release);
    if (isReleaseRetired(kv, release) || kv.get(key) !== undefined) return;
    const current = yield* getAcceptedSystemSpec({
      db: tx,
      selection: undefined,
    });
    if (isScheduleDispatcher(current, release)) {
      return [{ status: 'schedule-dispatcher' as const }];
    }
    const spec = yield* getAcceptedSystemSpec({ db: tx, selection: release });
    if (!spec) return yield* makeZerospinError('owner-release-not-accepted');
    const incoming = yield* readExecutableReleaseDependencies(tx, kv, release);
    if (incoming.length) return incoming;
    // Closing application use and freezing the stream decisions must commit
    // together so simultaneous sibling retirements cannot both keep a stream.
    const stops = yield* readSelectionStops({ db: tx, kv, release });
    kv.put<IPendingReleaseRetirement>(key, { release, stops });
    return undefined;
  },
);

const drainSelectionStops = Effect.fn('SystemRepo.drainSelectionStops')(
  function* (props: { storage: IRetirementStorage; release: IOwnerRelease }) {
    const { storage, release } = props;
    const { kv } = storage;
    const pending = kv.get<IPendingReleaseRetirement>(
      pendingReleaseRetirementKey(release),
    );
    if (!pending?.stops.length) return;
    const openPublisher =
      'aggregateName' in release
        ? ({
            systemId,
            serviceName,
            serviceVersion,
          }: ISelectionStop['binding']) =>
            getServiceVersionRepo({
              key: { systemId, serviceName, serviceVersion },
            })
        : ({
            systemId,
            aggregateId,
            aggregateName,
            aggregateVersion,
          }: ISelectionStop['binding']) =>
            getAggregateVersionRepo({
              key: { systemId, aggregateId, aggregateName, aggregateVersion },
            });
    yield* Effect.forEach(
      pending.stops,
      stop =>
        Effect.gen(function* () {
          const repo = yield* openPublisher(stop.binding);
          if (!canDispatchSelectionStop(kv, release, stop)) return false;
          return yield* Effect.promise(() => repo.stopSelection(stop)).pipe(
            Effect.flatMap(readRpcEnvelope),
          );
        }).pipe(
          // The stop duty remains independently observable and its exact inputs
          // stay under alarm recovery if a publisher is unreachable.
          Effect.catchCause(() => Effect.succeed(false)),
          Effect.tap(complete =>
            Effect.sync(() => {
              if (complete) {
                storage.transactionSync(() =>
                  acknowledgeSelectionStop(kv, release, stop),
                );
              }
            }),
          ),
        ),
      { concurrency: 8, discard: true },
    );
  },
);

type IRetirementStorage = Pick<DurableObjectStorage, 'kv' | 'transactionSync'>;

const finishRetirement = Effect.fn('SystemRepo.finishRetirement')(
  function* (props: {
    db: IDb<typeof systemRepoDbConfig>;
    storage: IRetirementStorage;
    release: IOwnerRelease;
  }) {
    const { db, storage, release } = props;

    const { kv } = storage;
    const observations = new Map<string, IReleaseUseBlocker>();
    let registrations = registeredReleaseUses(kv, release);
    while (true) {
      for (const blocker of yield* reconcileReleaseUse(
        storage,
        registrations,
      )) {
        observations.set(releaseUseKey(blocker), blocker);
      }

      // The inspection crosses owner RPC boundaries. Recheck accepted and
      // pending dependencies and registrations before finalizing.
      const decision = yield* decideRetirementTx(db, kv, release, observations);
      if (!('uninspected' in decision)) return decision;
      registrations = decision.uninspected;
    }
  },
);

/**
 * SystemRepo fences subscription consumers before the publisher can stop their
 * streams. Ordinary retirement still makes one decision after inspecting uses.
 */
export const retireRelease = Effect.fn('SystemRepo.retireRelease')(
  function* (props: {
    db: IDb<typeof systemRepoDbConfig>;
    storage: IRetirementStorage;
    release: IOwnerRelease;
    commitWithRecovery: IRecoveryRegistry['commitWithRecovery'];
  }) {
    const { db, storage, release, commitWithRecovery } = props;

    const { kv } = storage;
    if (isReleaseRetired(kv, release)) {
      return { status: 'retired', release } as const;
    }
    const spec = yield* getAcceptedSystemSpec({ db, selection: release });
    if (!spec) return yield* makeZerospinError('owner-release-not-accepted');
    const { declared } = getDeclaredOwnerRelease(spec, release);
    if (Object.keys(declared.subscriptions ?? {}).length) {
      if (kv.get(pendingReleaseRetirementKey(release)) === undefined) {
        const blockers = yield* readExecutableReleaseDependencies(
          db,
          kv,
          release,
        );
        if (blockers.length) {
          return { status: 'blocked', release, blockers } as const;
        }
        const rechecked = yield* commitWithRecovery(
          fenceSelectionConsumer(db, kv, release),
        );
        if (rechecked?.length) {
          return { status: 'blocked', release, blockers: rechecked } as const;
        }
      }
      yield* drainSelectionStops({ storage, release });
    }
    return yield* finishRetirement({ db, storage, release });
  },
);

export const recoverReleaseRetirements = Effect.fn(
  'SystemRepo.recoverReleaseRetirements',
)(function* (props: {
  db: IDb<typeof systemRepoDbConfig>;
  storage: IRetirementStorage;
}) {
  const { db, storage } = props;
  yield* Effect.forEach(
    readPendingReleaseRetirements(storage.kv),
    ({ release }) =>
      drainSelectionStops({ storage, release }).pipe(
        Effect.andThen(finishRetirement({ db, storage, release })),
      ),
    { concurrency: 8, discard: true },
  );
});
