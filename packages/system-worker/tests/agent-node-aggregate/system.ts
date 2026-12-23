import { makeConfig } from '@zerospin/core/system/make/makeConfig';
import { makeSystem } from '@zerospin/core/system/make/makeSystem/makeSystem';

import { agentAccountV1 } from '../declarations/aggregates/agentAccountV1.ts';

import { agentAccountV2 } from './agentAccountV2.ts';
import { aggregateExpiryV1 } from './aggregateExpiryV1.ts';

export const system = makeSystem({
  name: 'service-publication',
  aggregates: {
    'agent-account': {
      releases: { 1: agentAccountV1, 2: agentAccountV2 },
      agents: { 'aggregate-expiry': aggregateExpiryV1 },
    },
  },
});
// oxlint-disable-next-line import/no-default-export -- The production config alias supplies this scenario's System.
export default makeConfig({ system });
