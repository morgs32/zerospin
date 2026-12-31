import type { IAnyAggregateActorRelease } from '@zerospin/core/aggregateActor/types';
import type { EncodedAggregateCommandSchema } from '@zerospin/core/contracts/CommandSchema';
import { actorIdentityClaims } from '@zerospin/core/identity/actorClaimsSchema';
import { makeZerospinError, mapParseError } from '@zerospin/error';
import { makeFn } from '@zerospin/logger';
import * as Schema from 'effect/Schema';

/** Decode claims with the recorded actor's schema and enforce aggregate identity. */
export const decodeAndValidateActorClaims = makeFn(
  'AggregateVersionRepo.decodeAndValidateActorClaims',
)(function* (
  command: typeof EncodedAggregateCommandSchema.Type,
  actor: IAnyAggregateActorRelease | undefined,
) {
  if (actor === undefined || !('claims' in command)) return undefined;
  if (!actor.authentication || !actor.claimsSchema) {
    return yield* makeZerospinError('command-admission-grant-invalid');
  }
  const schema =
    command.origin !== 'session'
      ? actorIdentityClaims(
          actor.authentication.identity,
          actor.authentication.claimsSchema ?? Schema.Struct({}),
        )
      : actor.claimsSchema;
  const claims = yield* Schema.decodeUnknownEffect(schema)(command.claims, {
    onExcessProperty: 'error',
  }).pipe(
    mapParseError({
      code: 'command-claims-unsupported',
      prefix: 'Invalid retained actor identity',
    }),
  );
  if (command.origin !== 'session') {
    return { ...claims, aggregateId: command.aggregateId };
  }
  if (
    !('aggregateId' in claims) ||
    claims.aggregateId !== command.aggregateId
  ) {
    return yield* makeZerospinError('aggregate-command-scope-mismatch');
  }
  return claims;
});
