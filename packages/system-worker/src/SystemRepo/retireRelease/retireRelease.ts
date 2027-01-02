import { makeTx } from '@zerospin/core/drizzle/make/makeTx';
import type { IDb, ITx } from '@zerospin/core/drizzle/types';
import {
  ownerReleaseKey,
  type IOwnerRelease,
} from '@zerospin/core/system/ownerReleaseDeployment';
import { readRpcEnvelope } from '@zerospin/core/utils/readRpcEnvelope';
import * as Effect from 'effect/Effect';
import * as Exit from 'effect/Exit';

import { getAggregateVersionRepo } from '../../AggregateVersionRepo/getAggregateVersionRepo.js';
import { getServiceVersionRepo } from '../../ServiceVersionRepo/getServiceVersionRepo.js';
import { reconcileReleaseUse } from '../releaseUse/reconcileReleaseUse.js';
import { registeredReleaseUses } from '../releaseUse/releaseUse.js';
import type { systemRepoDbConfig } from '../systemRepoDbConfig.js';

import {
  finishReleaseRetirement,
  isReleaseRetirementComplete,
  readPendingReleaseRetirement,
  readPendingReleaseRetirements,
  readReleaseRetirementGroup,
  retirementGroupId,
  startReleaseRetirement,
  writePendingReleaseRetirement,
} from './retiredRelease.js';
import {
  acknowledgeSelectionStop,
  canDispatchSelectionStop,
  readSelectionStops,
} from './selectionRetirement.js';

export type IReleaseRetirementBlocker = {
  status: 'overlapping-retirement';
  releases: readonly IOwnerRelease[];
};

export type IReleaseRetirementResult =
  | { status: 'retiring' | 'retired'; releases: readonly IOwnerRelease[] }
  | {
      status: 'blocked';
      releases: readonly IOwnerRelease[];
      blockers: readonly IReleaseRetirementBlocker[];
    };

export function readReleaseRetirement(
  kv: SyncKvStorage,
  requested: readonly IOwnerRelease[],
): IReleaseRetirementResult {
  const releases = Array.from(
    new Map(requested.map(release => [ownerReleaseKey(release), release])),
  )
    .sort(([left], [right]) => (left < right ? -1 : left === right ? 0 : 1))
    .map(([, release]) => release);
  const id = retirementGroupId(releases);
  const pending = readPendingReleaseRetirement(kv, id);
  if (pending) return { status: 'retiring', releases: pending.releases };
  const blockers = new Map<string, IReleaseRetirementBlocker>();
  for (const release of releases) {
    const overlapping = readReleaseRetirementGroup(kv, release);
    if (overlapping) {
      blockers.set(retirementGroupId(overlapping.releases), {
        status: 'overlapping-retirement',
        releases: overlapping.releases,
      });
    }
  }
  if (isReleaseRetirementComplete(kv, id)) {
    return { status: 'retired', releases };
  }
  return { status: 'blocked', releases, blockers: [...blockers.values()] };
}

/** Activation checks eligibility and arms recovery before this guarded write. */
export function retireReleases(
  kv: SyncKvStorage,
  requested: readonly IOwnerRelease[],
): IReleaseRetirementResult {
  const result = readReleaseRetirement(kv, requested);
  if (result.status !== 'blocked' || result.blockers.length) return result;
  const { releases } = result;
  startReleaseRetirement(kv, retirementGroupId(releases), releases);
  return { status: 'retiring', releases };
}

type IRetirementStorage = Pick<DurableObjectStorage, 'kv' | 'transactionSync'>;

function readGroupUses(kv: SyncKvStorage, releases: readonly IOwnerRelease[]) {
  return releases.flatMap(release => registeredReleaseUses(kv, release));
}

const captureSelectionStops = makeTx('SystemRepo.captureSelectionStops')(
  function* (
    db: ITx<typeof systemRepoDbConfig>,
    kv: SyncKvStorage,
    id: string,
  ) {
    const pending = readPendingReleaseRetirement(kv, id);
    if (pending?.phase !== 'workflows') return;
    // Inspection crosses RPC boundaries. A still-admitted source may have
    // registered a new follow-up Chain while an earlier inspection was running.
    if (readGroupUses(kv, pending.releases).length) return;
    const stops = yield* readSelectionStops({
      db,
      kv,
      releases: pending.releases,
    });
    if (!stops.length) {
      finishReleaseRetirement(kv, id, pending.releases);
      return;
    }
    writePendingReleaseRetirement(kv, id, {
      releases: pending.releases,
      phase: 'selections',
      stops,
    });
  },
);

const drainSelectionStops = Effect.fn('SystemRepo.drainSelectionStops')(
  function* (storage: IRetirementStorage, id: string) {
    const { kv } = storage;
    const pending = readPendingReleaseRetirement(kv, id);
    if (pending?.phase !== 'selections') return;
    yield* Effect.forEach(
      pending.stops,
      duty =>
        Effect.gen(function* () {
          const { release, stop } = duty;
          const {
            systemId,
            aggregateId,
            aggregateName,
            aggregateVersion,
            serviceName,
            serviceVersion,
          } = stop.binding;
          const repo = yield* 'aggregateName' in release
            ? getServiceVersionRepo({
                key: { systemId, serviceName, serviceVersion },
              })
            : getAggregateVersionRepo({
                key: { systemId, aggregateId, aggregateName, aggregateVersion },
              });
          if (!canDispatchSelectionStop(kv, id, duty)) return;
          const complete = yield* Effect.promise(() =>
            repo.stopSelection(stop),
          ).pipe(Effect.flatMap(readRpcEnvelope));
          if (complete) {
            storage.transactionSync(() =>
              acknowledgeSelectionStop(kv, id, duty),
            );
          }
        }).pipe(
          // An unavailable publisher cannot discard the frozen stop or keep a
          // separate retirement group from progressing on subsequent alarms.
          Effect.timeout('30 seconds'),
          Effect.catchCause(() => Effect.void),
        ),
      { concurrency: 8, discard: true },
    );
    storage.transactionSync(() => {
      const retirement = readPendingReleaseRetirement(kv, id);
      if (retirement?.phase === 'selections' && !retirement.stops.length) {
        finishReleaseRetirement(kv, id, retirement.releases);
      }
    });
  },
);

export const recoverReleaseRetirements = Effect.fn(
  'SystemRepo.recoverReleaseRetirements',
)(function* (props: {
  db: IDb<typeof systemRepoDbConfig>;
  storage: IRetirementStorage;
}) {
  const { db, storage } = props;
  const { kv } = storage;
  const exits = yield* Effect.forEach(
    readPendingReleaseRetirements(kv),
    retirement =>
      Effect.gen(function* () {
        const id = retirementGroupId(retirement.releases);
        if (retirement.phase === 'workflows') {
          yield* reconcileReleaseUse(
            storage,
            readGroupUses(kv, retirement.releases),
          );
          yield* captureSelectionStops(db, kv, id);
        }
        yield* drainSelectionStops(storage, id);
      }).pipe(Effect.exit),
    { concurrency: 'unbounded' },
  );
  const failed = exits.find(Exit.isFailure);
  if (failed) return yield* Effect.failCause(failed.cause);
});
