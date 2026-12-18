import type { IAnyAggregateRelease } from '@zerospin/core/aggregate/types';
import { checkAggregateSessionAccess } from '@zerospin/core/aggregateActor/checkAggregateSessionAccess';
import { makeContractReadDb } from '@zerospin/core/contracts/make/makeContractReadDb';
import type { IDb } from '@zerospin/core/drizzle/types';
import { makeZerospinError } from '@zerospin/error';
import { readAggregateApi } from '@zerospin/system-worker/AggregateVersionRepo/readAggregateApi';
import * as Effect from 'effect/Effect';

/** Evaluate one verified user against this release's committed resources and pinned APIs. */
export const checkSessionAccess = Effect.fn(
  'AggregateVersionRepo.checkSessionAccess',
)(function* (props: {
  db: IDb;
  aggregateRelease: IAnyAggregateRelease;
  aggregateId: string;
  actorName: string;
  userId: string;
}) {
  const { db, aggregateRelease, aggregateId, actorName, userId } = props;
  const sessionAccess = aggregateRelease.actors[actorName]?.sessionAccess;
  if (!sessionAccess) {
    return yield* makeZerospinError('session-access-unavailable');
  }
  return yield* checkAggregateSessionAccess({
    aggregateId,
    userId,
    sessionAccess,
    db: makeContractReadDb({ db, models: aggregateRelease.models }),
    readAggregateApi: readAggregateApi({
      aggregateName: aggregateRelease.name,
      aggregateVersion: aggregateRelease.version,
      actorName,
    }),
  });
});
