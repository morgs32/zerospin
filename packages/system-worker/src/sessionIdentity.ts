import type { IIdentityBindings } from '@zerospin/core/identity/IdentityBindingsSchema';
import { pick } from 'es-toolkit';

import type {
  IAggregateActorSessionAdmission,
  IServiceActorSessionAdmission,
} from './ownerOperations/validateNativeActorSession.js';

/** Credentials, policy claims and authorization results never leave the release in a Session response. */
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
