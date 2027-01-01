import { runAuthoredCallback } from '@zerospin/core/execution/runAuthoredCallback';
import { AuthenticationPolicySchema } from '@zerospin/core/identity/AuthenticationPolicySchema';
import type { IAdmissionRequest } from '@zerospin/core/identity/types';
import type { IAnyServiceActorRelease } from '@zerospin/core/serviceActor/types';
import { NanoIdFactory } from '@zerospin/core/utils/NanoIdFactory';
import { makeZerospinError, mapParseError } from '@zerospin/error';
import { makeFn } from '@zerospin/logger';
import * as Effect from 'effect/Effect';
import * as Schema from 'effect/Schema';

/** Validate the policy, authenticate once, and encode the verified identity and optional expiry. */
export const authenticateServiceClaims = makeFn(
  'ServiceApi.authenticateServiceClaims',
)(function* (props: {
  actor: Pick<IAnyServiceActorRelease, 'claimsSchema' | 'authentication'>;
  request: IAdmissionRequest;
}) {
  const { actor, request } = props;
  const { authentication } = actor;
  if (!authentication || !actor.claimsSchema) {
    return yield* makeZerospinError('admission-policy-invalid');
  }
  yield* Schema.decodeUnknownEffect(AuthenticationPolicySchema)(
    authentication,
    {
      onExcessProperty: 'error',
    },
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
  const returned = yield* runAuthoredCallback({
    code: 'service-authentication-failed',
    program: Effect.suspend(() => authentication.authenticate({ credentials })),
  }).pipe(Effect.provide(NanoIdFactory));
  const claims = yield* Schema.decodeUnknownEffect(
    Schema.toType(actor.claimsSchema),
  )(returned, { onExcessProperty: 'error' }).pipe(
    mapParseError({
      code: 'identity-result-invalid',
      prefix: 'Invalid identity result',
    }),
  );
  return yield* Schema.encodeEffect(actor.claimsSchema)(claims).pipe(
    mapParseError({
      code: 'identity-result-invalid',
      prefix: 'Identity could not be encoded',
    }),
  );
});
