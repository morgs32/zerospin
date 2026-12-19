import { assertSessionClaims } from '@zerospin/core/identity/assertSessionClaims';
import type { IAggregateAuthenticationRequest } from '@zerospin/core/identity/types';
import { sessionKey } from '@zerospin/core/Node/sessionKey';
import { isZerospinError, makeZerospinError } from '@zerospin/error';

import { awaitConnectionStep } from '../Node/awaitConnectionStep.ts';
import { BrowserRpc } from '../Node/BrowserRpc.ts';
import { NodeCredentialsTimeoutError } from '../Node/NodeErrors.ts';
import { localDevelopmentHistory } from '../Node/selectDevelopmentStorage.ts';
import { waitForDevelopmentSystem } from '../Node/waitForDevelopmentSystem.ts';

import { aggregateNodeNetwork } from './aggregateNodeNetwork.ts';
import type { IAggregateNodeRequest } from './aggregateNodeRequest.ts';
import { aggregateSessionDiscovery } from './aggregateSessionDiscovery.ts';
import { makeAggregateNodeDefinition } from './makeAggregateNodeDefinition.ts';
import type { IAggregateNodeResolution } from './verifiedAggregateAdmission.ts';

export async function resolveAggregateNode(
  props: {
    request: IAggregateNodeRequest;
    aggregateId: string;
    getAdmission(): Promise<IAggregateAuthenticationRequest>;
    boundClaims?: Readonly<Record<string, unknown>> | undefined;
    revision: number;
    userId: string;
    offline: boolean;
    signal: AbortSignal;
  },
  retryGrant = true,
): Promise<IAggregateNodeResolution> {
  const {
    request,
    aggregateId,
    getAdmission,
    boundClaims,
    userId,
    revision,
    offline,
    signal,
  } = props;
  if (offline) {
    const entry = await awaitConnectionStep(
      aggregateSessionDiscovery.find(request, aggregateId, revision),
      signal,
    );
    if (entry.claims.userId !== userId) {
      throw makeZerospinError('node-authentication-identity-mismatch');
    }
    assertSessionClaims(boundClaims, entry.claims);
    const definition = await makeAggregateNodeDefinition(
      request,
      entry.claims,
      aggregateId,
      entry.grantId,
    );
    return { request, definition, revision, online: false };
  }
  const subject = { request, aggregateId, userId, revision };
  const expectedVersion = await aggregateSessionDiscovery.grantVersion(subject);
  const rejectAdmission = async (error: unknown): Promise<never> => {
    if (isZerospinError(error) && error.code === 'session-access-revoked') {
      await aggregateSessionDiscovery.observeGrant({
        ...subject,
        expectedVersion,
      });
    }
    throw error;
  };
  // Provider errors are not evidence that the server is unreachable.
  let timer: ReturnType<typeof setTimeout> | undefined;
  const admission = await awaitConnectionStep(
    Promise.race([
      getAdmission().catch(rejectAdmission),
      new Promise<never>((_, reject) => {
        timer = setTimeout(
          () =>
            reject(
              NodeCredentialsTimeoutError.make({ extra: { timeoutMs: 5000 } }),
            ),
          5000,
        );
      }),
    ]).finally(() => clearTimeout(timer)),
    signal,
  );
  if (!('credentials' in admission)) {
    throw makeZerospinError('session-credentials-invalid');
  }
  if (admission.aggregateId !== aggregateId) {
    throw makeZerospinError('session-aggregate-selection-mismatch');
  }
  const network = aggregateNodeNetwork(request, admission, boundClaims);
  const ticket = await waitForDevelopmentSystem(
    request.apiUrl,
    signal,
    () => BrowserRpc.run(network.ticketProgram()),
    { timeoutMs: 10_000 },
  ).catch(rejectAdmission);
  if (ticket.aggregateId !== aggregateId) {
    throw makeZerospinError('session-aggregate-selection-mismatch');
  }
  if (ticket.claims.userId !== userId) {
    throw makeZerospinError('node-authentication-identity-mismatch');
  }
  assertSessionClaims(boundClaims, ticket.claims);
  // A verified replacement must retire the old grant even if this tab detaches.
  const definition = await makeAggregateNodeDefinition(
    request,
    ticket.claims,
    ticket.aggregateId,
    ticket.grantId,
  );
  if (ticket.grantId !== undefined) {
    try {
      await aggregateSessionDiscovery.observeGrant({
        ...subject,
        expectedVersion,
        grant: {
          grantId: ticket.grantId,
          key: await sessionKey(definition.identity),
          claims: ticket.claims,
        },
      });
    } catch (error) {
      // Two concurrent first admissions cannot be ordered by opaque grant IDs.
      if (
        retryGrant &&
        isZerospinError(error) &&
        error.code === 'session-grant-changed'
      ) {
        return resolveAggregateNode(
          { ...subject, getAdmission, boundClaims, offline, signal },
          false,
        );
      }
      throw error;
    }
  }
  return {
    request,
    definition,
    revision,
    online: true,
    ticket: ticket.ticket,
    verified: {
      identity: definition.identity,
      admission,
      environment: ticket.environment,
      developmentHistory: localDevelopmentHistory(request.apiUrl, ticket),
    },
  };
}
