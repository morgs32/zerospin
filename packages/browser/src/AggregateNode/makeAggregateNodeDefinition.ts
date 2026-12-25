import type { IAggregateNodeDefinition } from '@zerospin/core/AggregateNode/types';
import { SessionIdentityClaimsSchema } from '@zerospin/core/aggregateSession/sessionIdentityBindings';
import { matchesSessionLock } from '@zerospin/core/identity/assertSessionClaims';
import { hashNodeValue } from '@zerospin/core/Node/sessionKey';
import { makeZerospinError } from '@zerospin/error';
import * as Schema from 'effect/Schema';

import type { IAggregateNodeRequest } from './aggregateNodeRequest.ts';
export async function makeAggregateNodeDefinition(
  request: IAggregateNodeRequest,
  claims: Readonly<Record<string, unknown>>,
  aggregateId: string,
): Promise<IAggregateNodeDefinition> {
  const { lock, localAccountId, ...configuration } = request;
  if (claims.aggregateId !== aggregateId) {
    throw makeZerospinError('session-aggregate-selection-mismatch');
  }
  if (
    lock.sessionName !== request.sessionName ||
    lock.aggregateName !== request.aggregateName ||
    lock.aggregateVersion !== request.aggregateVersion
  ) {
    throw makeZerospinError({ code: 'node-definition-session-mismatch' });
  }
  if (lock.origin.kind !== 'actor') {
    throw new Error('Application node requires an actor declaration');
  }
  if (localAccountId !== undefined) {
    const verified = Schema.decodeUnknownOption(SessionIdentityClaimsSchema, {
      onExcessProperty: 'error',
    })(claims);
    if (verified._tag === 'None' || !matchesSessionLock(verified.value, lock)) {
      throw makeZerospinError('session-identity-binding-invalid');
    }
  }
  return {
    identity: {
      ...configuration,
      aggregateId,
      actorName: lock.origin.actorName,
      actorVersion: lock.origin.actorVersion,
      claims,
      // Retained bindings are part of this exact Session lock, including on offline restore.
      definitionHash: await hashNodeValue(
        localAccountId === undefined
          ? lock
          : { lock, localAccountId, identityBindings: claims.identityBindings },
      ),
    },
    lock,
  };
}
