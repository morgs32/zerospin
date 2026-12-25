import { makeZerospinError } from '@zerospin/error';
import * as Cause from 'effect/Cause';
import * as Effect from 'effect/Effect';
import * as Schema from 'effect/Schema';

import type { IAnyAggregateRelease } from '../aggregate/types.ts';
import type { IAggregateApiRead } from '../contracts/aggregateApiDependencies.ts';
import { makeContractReadDb } from '../contracts/make/makeContractReadDb.ts';
import type { IDb } from '../drizzle/types.ts';
import { provideReleaseLayer } from '../execution/provideReleaseLayer.ts';

import { checkAggregateSessionAccess } from './checkAggregateSessionAccess.ts';
import { SessionAccessDenied } from './SessionAccessDenied.ts';
import type { IAnyAggregateActorRelease } from './types.ts';

/** Open, delivery, admission and fresh original execution share this read-only policy. */
export const authorizeIdentityActor = Effect.fn('authorizeIdentityActor')(
  function* (props: {
    aggregateRelease: IAnyAggregateRelease;
    actor: IAnyAggregateActorRelease;
    aggregateId: string;
    readAggregateApi: IAggregateApiRead;
    checkAccess?: (
      userId: string,
    ) => ReturnType<typeof checkAggregateSessionAccess>;
    db: IDb;
    facts: Readonly<Record<string, unknown>>;
    provideLayer?: typeof provideReleaseLayer;
  }) {
    const {
      aggregateRelease,
      actor,
      aggregateId,
      readAggregateApi,
      db,
      facts,
      provideLayer = provideReleaseLayer,
    } = props;
    const { authorize } = actor;
    if (!authorize) return yield* makeZerospinError('admission-policy-invalid');
    const allowed = yield* Effect.suspend(() =>
      authorize({
        aggregateId,
        db: makeContractReadDb({ db, models: actor.db.models }),
        identity: facts.identity,
        claims: facts.claims,
      }),
    ).pipe(
      program => provideLayer(aggregateRelease, program),
      Effect.as(true),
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
    if (!allowed || !actor.sessionAccess) return allowed;
    const identity = facts.identity;
    if (
      !Schema.is(Schema.Struct({ userId: Schema.NonEmptyString }))(identity)
    ) {
      return yield* makeZerospinError('session-access-subject-invalid');
    }
    if (props.checkAccess) return yield* props.checkAccess(identity.userId);
    return yield* checkAggregateSessionAccess({
      sessionAccess: actor.sessionAccess,
      aggregateId,
      userId: identity.userId,
      db: makeContractReadDb({ db, models: actor.db.models }),
      readAggregateApi,
    });
  },
);
