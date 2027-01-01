import { validOriginalAccess } from '@zerospin/core/actor/ActorAccessSchema';
import { adaptActorFacts } from '@zerospin/core/actor/adaptActorFacts';
import { resolveActorAdmission } from '@zerospin/core/actor/resolveActorAdmission';
import { decodeAndAdaptPayload } from '@zerospin/core/contracts/decodeAndAdaptPayload/decodeAndAdaptPayload';
import { validateIdentityPayload } from '@zerospin/core/identity/validateIdentityPayload';
import type { IAnyServiceRelease } from '@zerospin/core/service/types';
import { makeZerospinError, mapParseError } from '@zerospin/error';
import * as Effect from 'effect/Effect';
import * as Schema from 'effect/Schema';

import type { IServiceCommandOccurrence } from '../ServiceChain/types.js';

export const validateServiceReplayDecision = Effect.fn(
  'validateServiceReplayDecision',
)(function* (command: IServiceCommandOccurrence) {
  if (command.origin === 'subscription') {
    return yield* makeZerospinError('service-replay-original-decision-invalid');
  }
  const { actorAccess, outcome } = command;
  const deniedOutcome =
    outcome?._tag === 'Failure' &&
    outcome.failure.code === 'actor-access-denied' &&
    !('scope' in outcome.failure);
  // ServiceChain verifies the original operations before retaining this occurrence.
  if (
    outcome === null ||
    (actorAccess?._tag === 'ActorAccessDenied') !== deniedOutcome ||
    !validOriginalAccess({
      ...command,
      outcome,
      operations: [],
    })
  ) {
    return yield* makeZerospinError('service-replay-original-decision-invalid');
  }
});

/** Validate the original declaration and facts without running a receiving adapter or guard. */
export const validateServiceReplayActor = Effect.fn(
  'validateServiceReplayActor',
)(function* (
  release: IAnyServiceRelease,
  command: Extract<IServiceCommandOccurrence, { actorName: string }>,
) {
  const { actor, contract, claimsSchema } = yield* resolveActorAdmission({
    release,
    command,
  });
  const actorClaimsSchema: Schema.Decoder<{
    readonly identity: Readonly<Record<string, unknown>>;
    readonly expiresAt?: number;
  }> = claimsSchema;
  const actorClaims = yield* Schema.decodeUnknownEffect(actorClaimsSchema)(
    command.claims,
    {
      onExcessProperty: 'error',
    },
  ).pipe(
    mapParseError({
      code: 'service-command-claims-invalid',
      prefix: 'Invalid retained Actor facts',
    }),
  );
  const sourcePayload = yield* decodeAndAdaptPayload(contract, { command });
  yield* validateIdentityPayload({
    actor,
    contract,
    claims: actorClaims,
    payload: sourcePayload,
    requireBindings: false,
  });
  const originalAccess =
    command.actorAccess?._tag === 'Authorized'
      ? command.actorAccess.access
      : undefined;
  if (originalAccess !== undefined) {
    // A refusal or retirement must not hide invalid original access facts.
    yield* adaptActorFacts({
      newest: actor,
      fromVersion: actor.version,
      toVersion: actor.version,
      original: actorClaims,
      originalAccess,
    });
  }
  return { actor, contract, actorClaims, sourcePayload, originalAccess };
});
