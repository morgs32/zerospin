import type { IDevelopmentHistory } from '@zerospin/core/Node/DevelopmentHistorySchema';
import { sessionKey } from '@zerospin/core/Node/sessionKey';

import { makeSessionDiscovery } from '../Node/sessionDiscovery.ts';

import { makeServiceNodeDefinition } from './makeServiceNodeDefinition.ts';
import {
  makeServiceSharedWorkerRoutingKey,
  type IServiceNodeRequest,
} from './serviceNodeRequest.ts';

const discovery = makeSessionDiscovery('services');

export const serviceSessionDiscovery = {
  check: discovery.check,
  resolveDatabase: discovery.resolveDatabase,
  async find(request: IServiceNodeRequest, revision: number) {
    return discovery.find(
      await makeServiceSharedWorkerRoutingKey(request),
      revision,
    );
  },
  async remember(
    request: IServiceNodeRequest,
    claims: Readonly<Record<string, unknown>>,
    revision: number,
    proof?: IDevelopmentHistory,
  ) {
    const definition = await makeServiceNodeDefinition(request, claims);
    await discovery.remember(
      await makeServiceSharedWorkerRoutingKey(request),
      await sessionKey(definition.identity),
      claims,
      revision,
      proof,
    );
  },
};
