import type { IAggregateNodeDefinition } from '@zerospin/core/AggregateNode/types';
import { sessionIdentityClaimsSchema } from '@zerospin/core/aggregateSession/sessionIdentityBindings';
import { hashNodeValue } from '@zerospin/core/Node/sessionKey';
import { makeZerospinError } from '@zerospin/error';
import * as Schema from 'effect/Schema';

import {
  hasProtectedCommands,
  type IAggregateNodeRequest,
} from './aggregateNodeRequest.ts';
export async function makeAggregateNodeDefinition(
  request: IAggregateNodeRequest,
  claims: Readonly<Record<string, unknown>>,
  aggregateId: string,
): Promise<IAggregateNodeDefinition> {
  const { lock, localAccountId, ...configuration } = request;
  if (claims.aggregateId !== aggregateId) {
    throw makeZerospinError('session-aggregate-selection-mismatch');
  }
  if (lock.sessionName !== request.sessionName) {
    throw makeZerospinError({ code: 'node-definition-session-mismatch' });
  }
  if (lock.origin.kind !== 'actor') {
    throw new Error('Application node requires an actor declaration');
  }
  if (hasProtectedCommands(lock) !== (localAccountId !== undefined)) {
    throw makeZerospinError('node-authentication-identity-mismatch');
  }
  if (
    localAccountId !== undefined &&
    Schema.decodeUnknownOption(sessionIdentityClaimsSchema(lock.contracts), {
      onExcessProperty: 'error',
    })(claims)._tag === 'None'
  ) {
    throw makeZerospinError('session-identity-binding-invalid');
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
