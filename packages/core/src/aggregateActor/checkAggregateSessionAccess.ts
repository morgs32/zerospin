import { makeZerospinError } from '@zerospin/error';
import * as Cause from 'effect/Cause';
import * as Context from 'effect/Context';
import * as Effect from 'effect/Effect';

import {
  bindAggregateApiReads,
  type IAggregateApiRead,
} from '../contracts/aggregateApiDependencies.ts';
import type { IContractReadDb } from '../contracts/make/makeContractReadDb.ts';
import { runAuthoredCallback } from '../execution/runAuthoredCallback.ts';
import type { IAnyModels } from '../models/types.ts';

import { SessionAccessDenied } from './SessionAccessDenied.ts';
import type { IAggregateActorSessionAccess } from './types.ts';

/** Distinguish the authored denial from ordinary errors, including a spoofed refusal code. */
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
  return yield* runAuthoredCallback({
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
    ).pipe(
      Effect.updateContext<never, never>(() => Context.empty()),
      Effect.flatMap(result =>
        result === undefined
          ? Effect.succeed(true)
          : Effect.fail(makeZerospinError('session-access-unavailable')),
      ),
      Effect.catchCause(cause => {
        const reason = cause.reasons[0];
        return cause.reasons.length === 1 &&
          reason &&
          Cause.isFailReason(reason) &&
          reason.error instanceof SessionAccessDenied
          ? Effect.succeed(false)
          : Effect.failCause(
              Cause.map(cause, error =>
                error instanceof SessionAccessDenied
                  ? makeZerospinError('session-access-unavailable')
                  : error,
              ),
            );
      }),
    ),
    code: 'session-access-unavailable',
  });
});
