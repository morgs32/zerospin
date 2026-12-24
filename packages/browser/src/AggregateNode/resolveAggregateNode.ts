import { assertAggregateSessionClaims } from '@zerospin/core/identity/sameSessionIdentity';
import type { IAggregateAuthenticationRequest } from '@zerospin/core/identity/types';
import { sessionKey } from '@zerospin/core/Node/sessionKey';
import { makeZerospinError } from '@zerospin/error';

import { awaitConnectionStep } from '../Node/awaitConnectionStep.ts';
import { BrowserRpc } from '../Node/BrowserRpc.ts';
import { NodeCredentialsTimeoutError } from '../Node/NodeErrors.ts';
import { localDevelopmentHistory } from '../Node/selectDevelopmentStorage.ts';
import { waitForDevelopmentSystem } from '../Node/waitForDevelopmentSystem.ts';

import { aggregateNodeNetwork } from './aggregateNodeNetwork.ts';
import {
  hasProtectedCommands,
  type IAggregateNodeRequest,
} from './aggregateNodeRequest.ts';
import { aggregateSessionDiscovery } from './aggregateSessionDiscovery.ts';
import { makeAggregateNodeDefinition } from './makeAggregateNodeDefinition.ts';
import type { IAggregateNodeResolution } from './verifiedAggregateAdmission.ts';

export async function resolveAggregateNode(props: {
  request: IAggregateNodeRequest;
  aggregateId: string;
  getAdmission(): Promise<IAggregateAuthenticationRequest>;
  boundClaims?: Readonly<Record<string, unknown>> | undefined;
  revision: number;
  userId: string;
  offline: boolean;
  signal: AbortSignal;
}): Promise<IAggregateNodeResolution> {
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
  if (
    request.localAccountId !==
    (hasProtectedCommands(request.lock) ? userId : undefined)
  ) {
    throw makeZerospinError('node-authentication-identity-mismatch');
  }
  if (offline) {
    const entry = await awaitConnectionStep(
      aggregateSessionDiscovery.find(request, aggregateId, revision),
      signal,
    );
    if (
      entry.localAccountId !== request.localAccountId ||
      (entry.localAccountId ?? entry.claims.userId) !== userId
    ) {
      throw makeZerospinError('node-authentication-identity-mismatch');
    }
    assertAggregateSessionClaims(boundClaims, entry.claims);
    const definition = await makeAggregateNodeDefinition(
      request,
      entry.claims,
      aggregateId,
    );
    if (entry.key !== (await sessionKey(definition.identity))) {
      throw makeZerospinError('node-offline-identity-missing');
    }
    return { request, definition, revision, online: false };
  }
  // Provider errors are not evidence that the server is unreachable.
  let timer: ReturnType<typeof setTimeout> | undefined;
  const admission = await awaitConnectionStep(
    Promise.race([
      getAdmission(),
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
  const network = aggregateNodeNetwork(request, { admission }, boundClaims);
  const ticket = await waitForDevelopmentSystem(
    request.apiUrl,
    signal,
    () =>
      BrowserRpc.run(
        network.ticketProgram(
          request.localAccountId === undefined ? userId : undefined,
        ),
      ),
    { timeoutMs: 10_000 },
  );
  if (ticket.aggregateId !== aggregateId) {
    throw makeZerospinError('session-aggregate-selection-mismatch');
  }
  if (
    request.localAccountId === undefined &&
    (!('userId' in ticket.claims) || ticket.claims.userId !== userId)
  ) {
    throw makeZerospinError('node-authentication-identity-mismatch');
  }
  assertAggregateSessionClaims(boundClaims, ticket.claims);
  const definition = await makeAggregateNodeDefinition(
    request,
    ticket.claims,
    ticket.aggregateId,
  );
  return {
    request,
    definition,
    revision,
    online: true,
    ticket: ticket.ticket,
    verified: {
      identity: definition.identity,
      admission,
      renewal: ticket.openProof && { openProof: ticket.openProof },
      environment: ticket.environment,
      developmentHistory: localDevelopmentHistory(request.apiUrl, ticket),
    },
  };
}
