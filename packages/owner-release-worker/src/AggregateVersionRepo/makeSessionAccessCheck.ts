import type { IAnyAggregateRelease } from '@zerospin/core/aggregate/types';
import { checkAggregateSessionAccess } from '@zerospin/core/aggregateActor/checkAggregateSessionAccess';
import { makeContractReadDb } from '@zerospin/core/contracts/make/makeContractReadDb';
import { subscribeToRowChanges } from '@zerospin/core/drizzle/rowChanges';
import type { IDb } from '@zerospin/core/drizzle/types';
import {
  makePredicateDependencies,
  type IPredicateDependencies,
} from '@zerospin/core/models/reads/predicateDependencies';
import { makeZerospinError } from '@zerospin/error';
import { readAggregateApi } from '@zerospin/system-worker/AggregateVersionRepo/readAggregateApi';
import * as Effect from 'effect/Effect';

interface IDecision {
  dependencies: IPredicateDependencies;
  accessSince?: number | null;
}

/** One Repo activation binds one Aggregate instance and release. */
export function makeSessionAccessCheck(props: {
  db: IDb;
  aggregateRelease: IAnyAggregateRelease;
  aggregateId: string;
}) {
  const { db, aggregateRelease, aggregateId } = props;
  const decisions = new Map<string, IDecision>();
  let unsubscribe: (() => void) | undefined;

  function discard(key: string, decision: IDecision) {
    if (decisions.get(key) !== decision) return;
    decisions.delete(key);
    if (!decisions.size) {
      unsubscribe?.();
      unsubscribe = undefined;
    }
  }

  // A commit can discard an in-flight check. Completing it only updates its
  // own entry, never a replacement for the same Actor and user.
  function trackReads(key: string) {
    const decision: IDecision = { dependencies: makePredicateDependencies() };
    decisions.set(key, decision);
    unsubscribe ??= subscribeToRowChanges(db, changes => {
      for (const [subject, entry] of decisions) {
        if (entry.dependencies.matches(changes)) discard(subject, entry);
      }
    });
    return decision;
  }

  return Effect.fn('AggregateVersionRepo.evaluateSessionAccess')(
    function* (subject: { actorName: string; userId: string }) {
      const { actorName, userId } = subject;
      const sessionAccess = aggregateRelease.actors[actorName]?.sessionAccess;
      if (!sessionAccess) {
        return yield* makeZerospinError('session-access-unavailable');
      }
      const key = JSON.stringify([actorName, userId]);
      const cached = decisions.get(key)?.accessSince;
      if (cached !== undefined) {
        return cached === null ? null : new Date(cached);
      }

      const decision = trackReads(key);
      const read = readAggregateApi({
        aggregateName: aggregateRelease.name,
        aggregateVersion: aggregateRelease.version,
        actorName,
      });
      const accessSince = yield* checkAggregateSessionAccess({
        aggregateId,
        userId,
        sessionAccess,
        db: makeContractReadDb({
          db,
          models: aggregateRelease.models,
          dependencies: decision.dependencies,
        }),
        // bindAggregateApiReads calls this only when the method Effect runs.
        readAggregateApi: (...args) => {
          discard(key, decision);
          return read(...args);
        },
      }).pipe(Effect.onError(() => Effect.sync(() => discard(key, decision))));
      decision.accessSince = accessSince?.getTime() ?? null;
      return accessSince;
    },
  );
}
