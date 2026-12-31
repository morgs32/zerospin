import { makeZerospinError, mapParseError } from '@zerospin/error';
import * as Effect from 'effect/Effect';
import * as Schema from 'effect/Schema';

import { ActorFactsSchema } from '../contracts/CommandSchema.ts';
import { directActorFacts } from '../identity/actorClaimsSchema.ts';

import type { IAnyActorRelease } from './types.ts';

/** An initializer declaration grants exactly its named command, not any Actor or trusted grant. */
export function resolveInitializationCommand(
  actor:
    | IAnyActorRelease<'aggregate'>
    | IAnyActorRelease<'service'>
    | undefined,
  commandName: string,
) {
  const command = actor?.session?.initialize?.command;
  return command?.commandName === commandName ? command : undefined;
}

export const encodeInitializationFacts = Effect.fn('encodeInitializationFacts')(
  function* (props: {
    actor: IAnyActorRelease<'aggregate'> | IAnyActorRelease<'service'>;
    facts: Readonly<Record<string, unknown>>;
  }) {
    const { actor, facts } = props;
    if (!actor.authentication)
      return yield* makeZerospinError('admission-policy-invalid');
    const parse = mapParseError({
      code: 'authorization-claims-invalid',
      prefix: 'Invalid initializer Actor facts',
    });
    const encoded = yield* Schema.encodeUnknownEffect(
      directActorFacts(actor.authentication),
    )({
      identity: facts.identity,
      claims: facts.claims,
      ...(facts.expiresAt === undefined ? {} : { expiresAt: facts.expiresAt }),
    }).pipe(parse);
    return yield* Schema.decodeUnknownEffect(ActorFactsSchema)(encoded, {
      onExcessProperty: 'error',
    }).pipe(parse);
  },
);
