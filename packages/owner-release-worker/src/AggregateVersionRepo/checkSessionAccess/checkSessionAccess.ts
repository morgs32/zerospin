import { authorizeActor } from '@zerospin/core/actor/authorizeActor';
import type { IAnyAggregateRelease } from '@zerospin/core/aggregate/types';
import type { IDb } from '@zerospin/core/drizzle/types';
import { actorIdentityClaims } from '@zerospin/core/identity/actorClaimsSchema';
import { makeZerospinError, mapParseError } from '@zerospin/error';
import { readAggregateApi } from '@zerospin/system-worker/AggregateVersionRepo/readAggregateApi';
import { readAggregateMaterializationHead } from '@zerospin/system-worker/AggregateVersionRepo/readAggregateMaterializationHead';
import * as Effect from 'effect/Effect';
import * as Schema from 'effect/Schema';

import { catchupMaterialization } from '../catchupMaterialization/catchupMaterialization.js';

export const decodeSessionAccess = Effect.fn(
  'AggregateVersionRepo.decodeSessionAccess',
)(function* (props: {
  aggregateRelease: IAnyAggregateRelease;
  aggregateId: string;
  subject: unknown;
}) {
  const { aggregateRelease: release, aggregateId, subject: input } = props;
  const subject = yield* Schema.decodeUnknownEffect(
    Schema.Struct({
      actorName: Schema.NonEmptyString,
      origin: Schema.Literals(['session', 'direct']),
      claims: Schema.Record(Schema.String, Schema.Unknown),
    }),
  )(input, { onExcessProperty: 'error' }).pipe(
    mapParseError({
      code: 'session-access-subject-invalid',
      prefix: 'Invalid Aggregate Actor access subject',
    }),
  );
  const { actorName, claims } = subject;
  const actor = release.actors[actorName];
  if (
    !actor?.authentication ||
    !actor.claimsSchema ||
    (subject.origin === 'session' &&
      (!actor.session || claims.aggregateId !== aggregateId))
  ) {
    return yield* makeZerospinError('session-access-subject-invalid');
  }
  const schema =
    subject.origin === 'direct'
      ? actorIdentityClaims(
          actor.authentication.identity,
          actor.authentication.claimsSchema ?? Schema.Struct({}),
        )
      : actor.claimsSchema;
  const facts = yield* Schema.decodeUnknownEffect(schema)(claims, {
    onExcessProperty: 'error',
  }).pipe(
    mapParseError({
      code: 'session-access-subject-invalid',
      prefix: 'Invalid authenticated Actor facts',
    }),
  );
  return { release, actor, aggregateId, facts };
});

export const evaluateSessionAccess = Effect.fn(
  'AggregateVersionRepo.evaluateSessionAccess',
)(function* (props: {
  db: IDb;
  subject: Effect.Success<ReturnType<typeof decodeSessionAccess>>;
}) {
  const { db, subject } = props;
  const { release, actor, aggregateId, facts } = subject;
  const result = yield* authorizeActor({
    release,
    actor,
    aggregateId,
    db,
    facts,
    readAggregateApi: readAggregateApi({
      aggregateName: release.name,
      aggregateVersion: release.version,
      actorName: actor.name,
    }),
  });
  return result._tag === 'Authorized';
});

type IMaterialization = Parameters<typeof catchupMaterialization>[0];

/** A replay failure withholds access. It cannot reject a staged command. */
export function prepareSessionAccess(props: IMaterialization) {
  return catchupMaterialization(props).pipe(
    Effect.catchCause(() =>
      Effect.fail(
        makeZerospinError({
          code: 'session-access-unavailable',
          message: 'Unable to bring the Actor membership view up to date.',
        }),
      ),
    ),
  );
}

export const checkSessionAccess = Effect.fn(
  'AggregateVersionRepo.checkSessionAccess',
)(function* (
  props: IMaterialization & {
    db: IDb;
    subject: Effect.Success<ReturnType<typeof decodeSessionAccess>>;
  },
) {
  const { repo, db, key, subject } = props;
  yield* prepareSessionAccess({ repo, key });
  const { aggregateIndex } = readAggregateMaterializationHead(db);
  return (yield* evaluateSessionAccess({ db, subject }))
    ? aggregateIndex
    : null;
});
