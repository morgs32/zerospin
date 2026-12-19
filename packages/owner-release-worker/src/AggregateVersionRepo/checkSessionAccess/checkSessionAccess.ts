import { makeZerospinError } from '@zerospin/error';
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
    subject: { actorName: string; userId: string };
    evaluate: ReturnType<typeof makeSessionAccessCheck>;
  },
) {
  const { repo, key, subject, evaluate } = props;
  yield* prepareSessionAccess({ repo, key });
  return yield* evaluate(subject);
});
