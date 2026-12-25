import type { IAnyAggregateActorRelease } from '@zerospin/core/aggregateActor/types';
import { runAuthoredCallback } from '@zerospin/core/execution/runAuthoredCallback';
import { aggregateIdentityClaims } from '@zerospin/core/identity/actorClaimsSchema';
import { AuthenticationPolicySchema } from '@zerospin/core/identity/AuthenticationPolicySchema';
import type { IAggregateAuthenticationRequest } from '@zerospin/core/identity/types';
import { NanoIdFactory } from '@zerospin/core/utils/NanoIdFactory';
import { makeZerospinError, mapParseError } from '@zerospin/error';
import * as Clock from 'effect/Clock';
import * as Effect from 'effect/Effect';
import * as Schema from 'effect/Schema';

import { projectionField } from '../../../../aggregateProjection/aggregateProjectionIdentity.js';

/** Authenticate complete claims for the explicitly requested aggregate. */
export const authenticateAggregateClaims = Effect.fn(
  'AggregateApi.authenticateAggregateClaims',
)(function* (props: {
  actor: Pick<
    IAnyAggregateActorRelease,
    | 'claimsSchema'
    | 'authentication'
    | 'identityBindings'
    | 'session'
    | 'capturedSelections'
  >;
  request: IAggregateAuthenticationRequest;
}) {
  const { actor, request } = props;
  const { authentication } = actor;

  if (!authentication) {
    return yield* makeZerospinError('admission-policy-invalid');
  }
  // 1 — validate the authored policy and incoming credentials
  yield* Schema.decodeUnknownEffect(AuthenticationPolicySchema)(
    authentication,
    { onExcessProperty: 'error' },
  ).pipe(
    mapParseError({
      code: 'admission-policy-invalid',
      prefix: 'Invalid actor authentication policy',
    }),
  );
  const credentials = yield* Schema.decodeUnknownEffect(
    authentication.credentialsSchema,
  )(request.credentials, { onExcessProperty: 'error' }).pipe(
    mapParseError({
      code: 'authentication-credentials-invalid',
      prefix: 'Invalid authentication credentials',
    }),
  );

  // 2 — authenticate once, then validate the server-produced complete claims
  const result = yield* runAuthoredCallback({
    code: 'aggregate-authentication-failed',
    program: Effect.suspend(() =>
      authentication.authenticate({
        aggregateId: request.aggregateId,
        credentials,
      }),
    ),
  }).pipe(Effect.provide(NanoIdFactory));

  // The Actor supplies the stable identity and current claims. Only the
  // addressed release can supply the grants. The address comes from the request.

  if (!actor.identityBindings) {
    return yield* makeZerospinError('admission-policy-invalid');
  }
  const { identity, claims, expiresAt } = aggregateIdentityClaims(
    authentication.identity,
    authentication.claimsSchema ?? Schema.Struct({}),
  ).fields;
  const encoded = yield* Schema.encodeUnknownEffect(
    Schema.Struct({ identity, claims, expiresAt }),
  )(result, { onExcessProperty: 'error' }).pipe(
    mapParseError({
      code: 'identity-result-invalid',
      prefix: 'Invalid identity result',
    }),
  );
  if (
    encoded.expiresAt !== undefined &&
    encoded.expiresAt <= (yield* Clock.currentTimeMillis)
  ) {
    return yield* makeZerospinError('session-access-expired');
  }
  const projection: Record<string, string> = {};
  const field = yield* projectionField(actor);
  if (field !== undefined) {
    const value = encoded.identity[field];
    if (typeof value !== 'string') {
      return yield* makeZerospinError('identity-result-invalid');
    }
    projection[field] = value;
  }
  return {
    ...encoded,
    aggregateId: request.aggregateId,
    projection,
    identityBindings: actor.identityBindings,
  };
});
