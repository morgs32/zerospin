import {
  matchesSessionLock,
  ServiceSessionIdentitySchema,
} from '@zerospin/core/identity/assertSessionClaims';
import { hashNodeValue } from '@zerospin/core/Node/sessionKey';
import type { IServiceNodeDefinition } from '@zerospin/core/ServiceNode/types';
import { makeZerospinError } from '@zerospin/error';
import * as Schema from 'effect/Schema';

import type { IServiceNodeRequest } from './serviceNodeRequest.ts';
export async function makeServiceNodeDefinition(
  request: IServiceNodeRequest,
  claims: Readonly<Record<string, unknown>>,
): Promise<IServiceNodeDefinition> {
  const { lock, localAccountId, ...configuration } = request;
  if (
    lock.sessionName !== request.sessionName ||
    lock.serviceName !== request.serviceName ||
    lock.serviceVersion !== request.serviceVersion
  ) {
    throw makeZerospinError({ code: 'node-definition-session-mismatch' });
  }
  const verified = Schema.decodeUnknownOption(ServiceSessionIdentitySchema, {
    onExcessProperty: 'error',
  })(claims);
  if (verified._tag === 'None' || !matchesSessionLock(verified.value, lock)) {
    throw makeZerospinError('session-identity-binding-invalid');
  }
  return {
    identity: {
      ...configuration,
      actorName: lock.actorName,
      actorVersion: lock.actorVersion,
      claims,
      // Existing Service producers used the lock alone when the selected account
      // equalled identity.userId. Preserve their SQLite file and tab journal.
      definitionHash: await hashNodeValue(
        verified.value.identity.userId === localAccountId
          ? lock
          : { lock, localAccountId },
      ),
    },
    lock,
  };
}
