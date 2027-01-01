import { makeZerospinError, mapParseError } from '@zerospin/error';
import * as Cause from 'effect/Cause';
import * as Clock from 'effect/Clock';
import * as Context from 'effect/Context';
import * as Effect from 'effect/Effect';
import * as Schema from 'effect/Schema';

import type { IAnyAggregateRelease } from '../aggregate/types.ts';
import {
  bindAggregateApiReads,
  type IAggregateApiRead,
} from '../contracts/aggregateApiDependencies.ts';
import { makeContractReadDb } from '../contracts/make/makeContractReadDb.ts';
import type { IDb } from '../drizzle/types.ts';
import { provideReleaseLayer } from '../execution/provideReleaseLayer.ts';
import { resolveModels } from '../models/selectionModels.ts';
import type { IAnyServiceRelease } from '../service/types.ts';

import { ActorAccessDenied } from './ActorAccessDenied.ts';
import { actorOwnerModels } from './actorOwnerModels.ts';
import type { IAnyActorRelease } from './types.ts';

export const requireUnexpired = Effect.fn('requireUnexpired')(function* (
  facts: Readonly<Record<string, unknown>>,
) {
  if (
    typeof facts.expiresAt === 'number' &&
    facts.expiresAt <= (yield* Clock.currentTimeMillis)
  ) {
    return yield* makeZerospinError('session-access-expired');
  }
});

/** Only an explicit refusal is definitive. Keep the access facts inside the addressed release. */
export const authorizeActor = Effect.fn('authorizeActor')(function* (
  props: {
    db: IDb;
    facts: Readonly<Record<string, unknown>>;
    readAggregateApi: IAggregateApiRead;
    provideLayer?: typeof provideReleaseLayer;
    positional?: true;
  } & (
    | {
        release: IAnyAggregateRelease;
        actor: IAnyActorRelease<'aggregate'>;
        aggregateId: string;
      }
    | {
        release: IAnyServiceRelease;
        actor: IAnyActorRelease<'service'>;
      }
  ),
) {
  const {
    actor,
    release,
    db,
    facts,
    readAggregateApi,
    provideLayer = provideReleaseLayer,
    positional,
  } = props;
  const { authorize, accessSchema } = actor;
  if (!authorize) return yield* makeZerospinError('admission-policy-invalid');
  const { models: _visible, ...sources } = resolveModels(release);
  return yield* Effect.suspend(() =>
    authorize({
      ...('aggregateId' in props ? { aggregateId: props.aggregateId } : {}),
      identity: facts.identity,
      ...(positional ? {} : { claims: facts.claims }),
      db: makeContractReadDb({
        db,
        models: actorOwnerModels(actor),
        ...sources,
        queryDb: actor.db,
        fenceRequiredRows: positional === true,
      }),
      aggregateApis: bindAggregateApiReads(
        actor.aggregateApis ?? {},
        readAggregateApi,
      ),
    }),
  ).pipe(
    program =>
      positional
        ? program.pipe(
            Effect.updateContext<never, unknown>(context =>
              Context.makeUnsafe(
                new Map([[Clock.Clock.key, Context.get(context, Clock.Clock)]]),
              ),
            ),
          )
        : provideLayer(release, program),
    // Check storage compatibility before admission as well as execution.
    // Invalid policy data would otherwise stall every retry at this position.
    Effect.flatMap(output =>
      (accessSchema
        ? Schema.decodeUnknownEffect(Schema.toType(accessSchema))(output)
        : Schema.decodeUnknownEffect(Schema.Undefined)(output).pipe(
            Effect.as({}),
          )
      ).pipe(
        Effect.flatMap(Schema.decodeUnknownEffect(Schema.JsonObject)),
        mapParseError({
          code: 'actor-access-invalid',
          prefix: 'Invalid Actor access facts',
        }),
      ),
    ),
    Effect.map(access => ({ _tag: 'Authorized' as const, access })),
    Effect.catchCause(cause => {
      const reason = cause.reasons[0];
      if (
        cause.reasons.length === 1 &&
        reason &&
        Cause.isFailReason(reason) &&
        reason.error instanceof ActorAccessDenied
      ) {
        return Effect.succeed({ _tag: 'ActorAccessDenied' as const });
      }
      return Effect.fail(
        makeZerospinError({
          code: 'session-access-unavailable',
          cause: Cause.pretty(cause),
        }),
      );
    }),
  );
});
