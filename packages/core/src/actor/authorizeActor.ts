import { makeZerospinError, mapParseError } from '@zerospin/error';
import * as Cause from 'effect/Cause';
import * as Clock from 'effect/Clock';
import * as Effect from 'effect/Effect';
import * as Schema from 'effect/Schema';

import type { IAnyAggregateRelease } from '../aggregate/types.ts';
import {
  bindAggregateApiReads,
  type IAggregateApiRead,
} from '../contracts/aggregateApiDependencies.ts';
import { makeContractReadDb } from '../contracts/make/makeContractReadDb.ts';
import { withLocalEvaluationContext } from '../contracts/withCommandEvaluationClock.ts';
import { makeTx } from '../drizzle/make/makeTx.ts';
import type { IDb, ITx } from '../drizzle/types.ts';
import { provideReleaseLayer } from '../execution/provideReleaseLayer.ts';
import { resolveModels } from '../models/selectionModels.ts';
import type { IAnyServiceRelease } from '../service/types.ts';

import { ActorAccessDenied } from './ActorAccessDenied.ts';
import { actorOwnerModels } from './actorOwnerModels.ts';
import type { IAccessSchema, IAnyActorRelease } from './types.ts';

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

export type IActorAuthorizationOwner =
  | {
      release: IAnyAggregateRelease;
      actor: IAnyActorRelease<'aggregate'>;
      aggregateId: string;
    }
  | {
      release: IAnyServiceRelease;
      actor: IAnyActorRelease<'service'>;
    };

function authorizationDb(
  scope: IActorAuthorizationOwner & { db: IDb },
  fenceRequiredRows = false,
) {
  const { actor, release, db } = scope;
  const { models: _ownerModels, ...sources } = resolveModels(release);
  return makeContractReadDb({
    db,
    models: actorOwnerModels(actor),
    ...sources,
    queryDb: actor.db,
    fenceRequiredRows,
  });
}

/** Request authorization can use admitted facts and explicitly pinned APIs. */
export const authorizeActor = Effect.fn('authorizeActor')(function* (
  props: IActorAuthorizationOwner & {
    db: IDb;
    facts: Readonly<Record<string, unknown>>;
    readAggregateApi: IAggregateApiRead;
    provideLayer?: typeof provideReleaseLayer;
  },
) {
  const {
    actor,
    release,
    facts,
    readAggregateApi,
    provideLayer = provideReleaseLayer,
  } = props;
  const { aggregateId } =
    'aggregateId' in props ? props : { aggregateId: undefined };
  const { authorize, accessSchema } = actor;
  if (!authorize) return yield* makeZerospinError('admission-policy-invalid');

  const program = Effect.suspend(() =>
    authorize({
      ...(aggregateId === undefined ? {} : { aggregateId }),
      identity: facts.identity,
      claims: facts.claims,
      db: authorizationDb(props),
      aggregateApis: bindAggregateApiReads(
        actor.aggregateApis ?? {},
        readAggregateApi,
      ),
    }),
  );
  return yield* authorizationResult(
    provideLayer(release, program),
    accessSchema,
  );
});

/** An observation uses the verified identity and local state at one evaluation. */
export const authorizeActorAtEvaluation = Effect.fn(
  'authorizeActorAtEvaluation',
)(function* (props: IActorAuthorizationOwner & { db: IDb; identity: unknown }) {
  const { actor, identity } = props;
  const { aggregateId } =
    'aggregateId' in props ? props : { aggregateId: undefined };
  const { authorize, accessSchema } = actor;
  if (!authorize || actor.aggregateApis) {
    return yield* makeZerospinError('admission-policy-invalid');
  }
  const program = Effect.suspend(() =>
    authorize({
      ...(aggregateId === undefined ? {} : { aggregateId }),
      identity,
      db: authorizationDb(props, true),
    }),
  );
  return yield* authorizationResult(
    withLocalEvaluationContext(program),
    accessSchema,
  );
});

/** Original scheduled authorization fences required reads under the owner execution permit. */
export const authorizeScheduledActor = makeTx('authorizeScheduledActor')(
  function* (tx: ITx, input: IActorAuthorizationOwner & { identity: unknown }) {
    return yield* authorizeActorAtEvaluation({ ...input, db: tx });
  },
);

/** Preserve explicit denials and validate private access before its consumer sees it. */
function authorizationResult<E, R>(
  program: Effect.Effect<void | Schema.JsonObject, E, R>,
  accessSchema: IAccessSchema | undefined,
) {
  return program.pipe(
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
}
