import { makeZerospinError } from '@zerospin/error';
import * as Cause from 'effect/Cause';
import * as Effect from 'effect/Effect';

import type { IAnyAggregateRelease } from '../aggregate/types.ts';
import { makeContractReadDb } from '../contracts/make/makeContractReadDb.ts';
import type { IDb } from '../drizzle/types.ts';
import { provideReleaseLayer } from '../execution/provideReleaseLayer.ts';

import { SessionAccessDenied } from './SessionAccessDenied.ts';
import type { IAnyAggregateActorRelease } from './types.ts';

/** Open, delivery, admission and fresh original execution share this read-only policy. */
export const authorizeIdentityActor = Effect.fn('authorizeIdentityActor')(
  function* (props: {
    aggregateRelease: IAnyAggregateRelease;
    actor: IAnyAggregateActorRelease;
    aggregateId: string;
    sessionName: string;
    db: IDb;
    facts: Readonly<Record<string, unknown>>;
    provideLayer?: typeof provideReleaseLayer;
  }) {
    const {
      aggregateRelease,
      actor,
      aggregateId,
      sessionName,
      db,
      facts,
      provideLayer = provideReleaseLayer,
    } = props;
    return yield* Effect.suspend(() =>
      actor.authorize({
        aggregateId,
        sessionName,
        db: makeContractReadDb({ db, models: aggregateRelease.models }),
        identity: facts.identity,
        claims: facts.claims,
      }),
    ).pipe(
      program => provideLayer(aggregateRelease, program),
      Effect.flatMap(result =>
        result === undefined
          ? Effect.succeed(true)
          : Effect.fail(makeZerospinError('session-access-unavailable')),
      ),
      Effect.catchCause(cause => {
        const reason = cause.reasons[0];
        if (
          cause.reasons.length === 1 &&
          reason &&
          Cause.isFailReason(reason) &&
          reason.error instanceof SessionAccessDenied
        ) {
          return Effect.succeed(false);
        }
        return Effect.fail(
          makeZerospinError({
            code: 'session-access-unavailable',
            cause: Cause.pretty(cause),
          }),
        );
      }),
    );
  },
);
