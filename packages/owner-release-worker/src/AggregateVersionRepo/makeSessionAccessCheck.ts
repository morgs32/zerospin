import { authorizeActor } from '@zerospin/core/actor/authorizeActor';
import type { IAnyAggregateRelease } from '@zerospin/core/aggregate/types';
import type { IDb } from '@zerospin/core/drizzle/types';
import { actorIdentityClaims } from '@zerospin/core/identity/actorClaimsSchema';
import { makeZerospinError, mapParseError } from '@zerospin/error';
import { readAggregateApi } from '@zerospin/system-worker/AggregateVersionRepo/readAggregateApi';
import type { IAggregateVersionRepo } from '@zerospin/system-worker/AggregateVersionRepo/types';
import * as Effect from 'effect/Effect';
import * as Schema from 'effect/Schema';

/** Bind one Aggregate instance. Every attempt uses its own verified facts and current reads. */
export function makeSessionAccessCheck(props: {
  db: IDb;
  aggregateRelease: IAnyAggregateRelease;
  aggregateId: string;
}) {
  const { db, aggregateRelease: release, aggregateId } = props;
  return Effect.fn('AggregateVersionRepo.evaluateSessionAccess')(function* (
    subject: Parameters<IAggregateVersionRepo['checkSessionAccess']>[0],
  ) {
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
    const result = yield* authorizeActor({
      release,
      actor,
      aggregateId,
      db,
      facts,
      readAggregateApi: readAggregateApi({
        aggregateName: release.name,
        aggregateVersion: release.version,
        actorName,
      }),
    });
    return result._tag === 'Authorized';
  });
}
