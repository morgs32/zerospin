import type { IDevelopmentHistory } from '@zerospin/core/Node/DevelopmentHistorySchema';
import { sessionKey } from '@zerospin/core/Node/sessionKey';

import { makeSessionDiscovery } from '../Node/sessionDiscovery.ts';

import {
  makeAggregateSharedWorkerRoutingKey,
  type IAggregateNodeRequest,
} from './aggregateNodeRequest.ts';
import { makeAggregateNodeDefinition } from './makeAggregateNodeDefinition.ts';

const discovery = makeSessionDiscovery('aggregates');

export const aggregateSessionDiscovery = {
  check: discovery.check,
  resolveDatabase: discovery.resolveDatabase,
  async find(
    request: IAggregateNodeRequest,
    aggregateId: string,
    revision: number,
  ) {
    return discovery.find(
      await makeAggregateSharedWorkerRoutingKey(request, aggregateId),
      revision,
    );
  },
  async remember(
    request: IAggregateNodeRequest,
    claims: Readonly<Record<string, unknown>>,
    aggregateId: string,
    revision: number,
    proof?: IDevelopmentHistory,
  ) {
    const definition = await makeAggregateNodeDefinition(
      request,
      claims,
      aggregateId,
    );
    await discovery.remember(
      await makeAggregateSharedWorkerRoutingKey(request, aggregateId),
      await sessionKey(definition.identity),
      claims,
      revision,
      proof,
    );
  },
};
