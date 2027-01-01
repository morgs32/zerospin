import type { IIdentityBindings } from '@zerospin/core/identity/IdentityBindingsSchema';
import { makeZerospinError } from '@zerospin/error';
import { pick } from 'es-toolkit';

import type {
  IAggregateActorSessionAdmission,
  IServiceActorSessionAdmission,
} from './ownerOperations/validateNativeActorSession.js';

/** Release responses keep credentials and private authorization results on the release. */
export function aggregateSessionIdentity(
  claims: IAggregateActorSessionAdmission['claims'],
) {
  return pick(claims, [
    'aggregateId',
    'identity',
    'identityBindings',
    'projection',
    'expiresAt',
  ]);
}

export function serviceSessionIdentity(
  claims: IServiceActorSessionAdmission['claims'],
  identityBindings: IIdentityBindings,
) {
  return {
    identity: claims.identity,
    identityBindings,
    ...(claims.expiresAt === undefined ? {} : { expiresAt: claims.expiresAt }),
  };
}

/** A fresh open has no bound Node yet. Identify the denied author by verified identity. */
export function identifyDeniedSession(
  claims: Readonly<Record<string, unknown>>,
) {
  return <E extends { code: string }>(error: E) =>
    error.code === 'session-access-revoked' && !('scope' in error)
      ? makeZerospinError({
          code: 'session-access-revoked',
          extra: { identity: claims.identity },
        })
      : error;
}
