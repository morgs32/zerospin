import type { IDb } from '@zerospin/core/drizzle/types';
import { makeZerospinError } from '@zerospin/error';
import { readAggregateMaterializationHead } from '@zerospin/system-worker/AggregateVersionRepo/readAggregateMaterializationHead';
import * as Effect from 'effect/Effect';

import { catchupMaterialization } from '../catchupMaterialization/catchupMaterialization.js';
import type { makeSessionAccessCheck } from '../makeSessionAccessCheck.js';

type IMaterialization = Parameters<typeof catchupMaterialization>[0];

/** A replay failure withholds access. It cannot reject a staged command. */
export function prepareSessionAccess(props: IMaterialization) {
  return catchupMaterialization(props).pipe(
    Effect.mapError(error =>
      makeZerospinError({
        code: 'session-access-unavailable',
        message: 'Unable to bring the Actor membership view up to date.',
        cause: error.code,
      }),
    ),
  );
}

export const checkSessionAccess = Effect.fn(
  'AggregateVersionRepo.checkSessionAccess',
)(function* (
  props: IMaterialization & {
    db: IDb;
    subject: Parameters<ReturnType<typeof makeSessionAccessCheck>>[0];
    evaluate: ReturnType<typeof makeSessionAccessCheck>;
  },
) {
  const { repo, db, key, subject, evaluate } = props;
  yield* prepareSessionAccess({ repo, key });
  const { aggregateIndex } = readAggregateMaterializationHead(db);
  return (yield* evaluate(subject)) ? aggregateIndex : null;
});
