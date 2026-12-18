import { makeZerospinError } from '@zerospin/error';
import * as Context from 'effect/Context';
import * as Effect from 'effect/Effect';

import {
  bindAggregateApiReads,
  type IAggregateApiRead,
} from '../contracts/aggregateApiDependencies.ts';
import type { IContractReadDb } from '../contracts/make/makeContractReadDb.ts';
import { runAuthoredCallback } from '../execution/runAuthoredCallback.ts';
import type { IAnyModels } from '../models/types.ts';

import type { IAggregateActorSessionAccess } from './types.ts';

/** Only an explicit null denies access. A failed check cannot end a grant. */
export const checkAggregateSessionAccess = Effect.fn(
  'checkAggregateSessionAccess',
)(function* (props: {
  sessionAccess: IAggregateActorSessionAccess;
  db: IContractReadDb<IAnyModels>;
  aggregateId: string;
  userId: string;
  readAggregateApi: IAggregateApiRead;
}) {
  const { sessionAccess, db, aggregateId, userId, readAggregateApi } = props;
  const accessSince = yield* runAuthoredCallback({
    program: Effect.suspend(() =>
      sessionAccess.check({
        aggregateId,
        userId,
        db,
        aggregateApis: bindAggregateApiReads(
          sessionAccess.aggregateApis ?? {},
          readAggregateApi,
        ),
      }),
    ).pipe(Effect.updateContext<never, never>(() => Context.empty())),
    code: 'session-access-unavailable',
  });
  if (
    accessSince === null ||
    (accessSince instanceof Date && Number.isFinite(accessSince.getTime()))
  ) {
    return accessSince;
  }
  return yield* makeZerospinError('session-access-unavailable');
});
