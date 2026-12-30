import { makeAggregate } from '@zerospin/core/aggregate/make/makeAggregate';

import { accountAuditorV1 } from '../aggregateActors/accountAuditorV1.ts';
import { viewerV1 } from '../aggregateActors/viewerV1.ts';
import { receiveCommandV1 } from '../contracts/receiveCommandV1.ts';

import { accountAggregate } from './accountAggregate.ts';

export const accountV1 = makeAggregate({
  definition: accountAggregate,
  version: 1,
  models: {},
  contracts: { receiveCommand: receiveCommandV1 },
  actors: {
    viewer: viewerV1,
    auditor: accountAuditorV1,
  },

  external: {},
});
