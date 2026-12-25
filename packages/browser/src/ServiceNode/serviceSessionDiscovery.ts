import type { IDevelopmentHistory } from '@zerospin/core/Node/DevelopmentHistorySchema';
import { hashNodeValue, sessionKey } from '@zerospin/core/Node/sessionKey';
import { omit } from 'es-toolkit';

import { makeSessionDiscovery } from '../Node/sessionDiscovery.ts';

import { makeServiceNodeDefinition } from './makeServiceNodeDefinition.ts';
import type { IServiceNodeRequest } from './serviceNodeRequest.ts';

const discovery = makeSessionDiscovery('services');

// References belong to the current login revision and are cleared at each
// account switch. Keep this address stable across changes to worker routing.
const serviceReference = (request: IServiceNodeRequest) =>
  hashNodeValue(omit(request, ['localAccountId']));

export const serviceSessionDiscovery = {
  check: discovery.check,
  resolveDatabase: discovery.resolveDatabase,
  async find(request: IServiceNodeRequest, revision: number) {
    return discovery.find(await serviceReference(request), revision);
  },
  async remember(
    request: IServiceNodeRequest,
    claims: Readonly<Record<string, unknown>>,
    revision: number,
    proof?: IDevelopmentHistory,
  ) {
    const definition = await makeServiceNodeDefinition(request, claims);
    await discovery.remember(
      await serviceReference(request),
      await sessionKey(definition.identity),
      claims,
      request.localAccountId,
      revision,
      proof,
    );
  },
};
