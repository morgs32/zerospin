import { assertSessionClaims } from '@zerospin/core/identity/assertSessionClaims';
import type { IAggregateAuthenticationRequest } from '@zerospin/core/identity/types';
import { makeZerospinError } from '@zerospin/error';

import { awaitConnectionStep } from '../Node/awaitConnectionStep.ts';
import { NodeCredentialsTimeoutError } from '../Node/NodeErrors.ts';
import { localDevelopmentHistory } from '../Node/selectDevelopmentStorage.ts';
import { waitForDevelopmentSystem } from '../Node/waitForDevelopmentSystem.ts';

import { aggregateNodeNetwork } from './aggregateNodeNetwork.ts';
import type { IAggregateNodeRequest } from './aggregateNodeRequest.ts';
import { aggregateSessionDiscovery } from './aggregateSessionDiscovery.ts';
import { makeAggregateNodeBaseline } from './makeAggregateNodeBaseline.ts';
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
    signal,
  } = props;
  if (props.offline) {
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
    );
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
  const snapshot = await waitForDevelopmentSystem(
    request.apiUrl,
    signal,
    () => aggregateNodeNetwork(request, admission).snapshot(null),
    { timeoutMs: 10_000 },
  );
  if (snapshot.aggregateId !== aggregateId) {
    throw makeZerospinError('session-aggregate-selection-mismatch');
  }
  if (snapshot.claims.userId !== userId) {
    throw makeZerospinError('node-authentication-identity-mismatch');
  }
  assertSessionClaims(boundClaims, snapshot.claims);
  const definition = await awaitConnectionStep(
    makeAggregateNodeDefinition(request, snapshot.claims, snapshot.aggregateId),
    signal,
  );
  return {
    request,
    definition,
    revision,
    online: true,
    verified: {
      identity: definition.identity,
      environment: snapshot.environment,
      developmentHistory: localDevelopmentHistory(request.apiUrl, snapshot),
      snapshot: makeAggregateNodeBaseline(snapshot),
      admission,
    },
  };
}
