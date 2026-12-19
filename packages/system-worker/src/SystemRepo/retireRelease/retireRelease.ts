import { makeTx } from '@zerospin/core/drizzle/make/makeTx';
import type { IDb, ITx } from '@zerospin/core/drizzle/types';
import {
  OwnerReleaseSchema,
  type IOwnerRelease,
} from '@zerospin/core/system/ownerReleaseDeployment';
import { makeZerospinError, mapParseError } from '@zerospin/error';
import * as Effect from 'effect/Effect';
import * as Schema from 'effect/Schema';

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

import {
  readExecutableReleaseDependencies,
  type IExecutableReleaseDependency,
} from './readExecutableReleaseDependencies.js';
import { isReleaseRetired, markReleaseRetired } from './retiredRelease.js';

export type IReleaseRetirementBlocker =
  | IReleaseUseBlocker
  | IExecutableReleaseDependency;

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
  Effect.Error<ReturnType<typeof readExecutableReleaseDependencies>>
> {
  if (isReleaseRetired(kv, release)) return { status: 'retired', release };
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
  const blockers = [...dependencies, ...uses];
  if (blockers.length) return { status: 'blocked', release, blockers };
  markReleaseRetired(kv, release);
  return { status: 'retired', release };
});

/**
 * SystemRepo keeps admission open while consulting release users. Only the final
 * synchronous decision can mark the release retired.
 *
 * 1. Identify an accepted release.
 * 2. Inspect registered uses.
 * 3. Decide against the current registrations.
 */
export const retireRelease = Effect.fn('SystemRepo.retireRelease')(function* (
  db: IDb<typeof systemRepoDbConfig>,
  storage: Pick<DurableObjectStorage, 'kv' | 'transactionSync'>,
  input: IOwnerRelease,
) {

  // 1 — Retrying a committed retirement must still succeed when the current
  // deployment omits the release.
  const release = yield* Schema.decodeUnknownEffect(OwnerReleaseSchema)(input, {
    onExcessProperty: 'error',
  }).pipe(
    mapParseError({
      code: 'owner-release-invalid',
      prefix: 'Invalid owner release',
    }),
  );
  const { kv } = storage;
  if (isReleaseRetired(kv, release)) {
    return { status: 'retired', release } as const;
  }
  if ((yield* getAcceptedSystemSpec({ db, selection: release })) === null) {
    return yield* makeZerospinError('owner-release-not-accepted');
  }

  // 2 — Owner inspection can cross an RPC boundary. Keep the observations keyed by
  // registration while new work can still arrive.
  const observations = new Map<string, IReleaseUseBlocker>();
  let registrations = registeredReleaseUses(kv, release);
  while (true) {
    for (const blocker of yield* reconcileReleaseUse(storage, registrations)) {
      observations.set(releaseUseKey(blocker), blocker);
    }

    // 3 — Recheck executable dependencies in the decision transaction. A
    // registration that appeared during inspection requires another pass.
    const decision = yield* decideRetirementTx(db, kv, release, observations);
    if (!('uninspected' in decision)) return decision;
    registrations = decision.uninspected;
  }
});
