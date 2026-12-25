import { assertSessionClaims } from '@zerospin/core/identity/assertSessionClaims';
import { sessionKey } from '@zerospin/core/Node/sessionKey';
import { makeZerospinError } from '@zerospin/error';

import type { ICredentialsAdmission } from '../browserSession/types.ts';
import { awaitConnectionStep } from '../Node/awaitConnectionStep.ts';
import { BrowserRpc } from '../Node/BrowserRpc.ts';
import { NodeCredentialsTimeoutError } from '../Node/NodeErrors.ts';
import { localDevelopmentHistory } from '../Node/selectDevelopmentStorage.ts';
import { waitForDevelopmentSystem } from '../Node/waitForDevelopmentSystem.ts';

import { makeServiceNodeDefinition } from './makeServiceNodeDefinition.ts';
import { serviceNodeNetwork } from './serviceNodeNetwork.ts';
import type { IServiceNodeRequest } from './serviceNodeRequest.ts';
import { serviceSessionDiscovery } from './serviceSessionDiscovery.ts';
import type { IServiceNodeResolution } from './verifiedServiceAdmission.ts';

export async function resolveServiceNode(props: {
  request: IServiceNodeRequest;
  getAdmission(): Promise<ICredentialsAdmission>;
  boundClaims?: Readonly<Record<string, unknown>> | undefined;
  revision: number;
  userId: string;
  offline: boolean;
  signal: AbortSignal;
}): Promise<IServiceNodeResolution> {
  const {
    request,
    getAdmission,
    boundClaims,
    userId,
    revision,
    offline,
    signal,
  } = props;
  if (request.localAccountId !== userId) {
    throw makeZerospinError('node-authentication-identity-mismatch');
  }
  if (offline) {
    const entry = await awaitConnectionStep(
      serviceSessionDiscovery.find(request, revision),
      signal,
    );
    assertSessionClaims(boundClaims, entry.claims);
    const definition = await makeServiceNodeDefinition(request, entry.claims);
    // Earlier Service discovery rows retain only the producer key. Recompute
    // it from the selected account and the complete verified binding.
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
  const network = serviceNodeNetwork(request, { admission, boundClaims });
  const ticket = await waitForDevelopmentSystem(
    request.apiUrl,
    signal,
    () => BrowserRpc.run(network.ticketProgram()),
    { timeoutMs: 10_000 },
  );
  assertSessionClaims(boundClaims, ticket.claims);
  const definition = await awaitConnectionStep(
    makeServiceNodeDefinition(request, ticket.claims),
    signal,
  );
  return {
    request,
    definition,
    revision,
    online: true,
    ticket: ticket.ticket,
    verified: {
      openProof: ticket.openProof,
      identity: definition.identity,
      admission,
      environment: ticket.environment,
      developmentHistory: localDevelopmentHistory(request.apiUrl, ticket),
    },
  };
}
