import { makeAggregate } from '@zerospin/core/aggregate/make/makeAggregate';

import { accountAuditorV1 } from '../aggregateActors/accountAuditorV1.ts';
import { viewerV1 } from '../aggregateActors/viewerV1.ts';
import { receiveCommandExtensionV1 } from '../contracts/receiveCommandExtensionV1.ts';
import { receiveCommandV1 } from '../contracts/receiveCommandV1.ts';
import { receivedCommandV1 } from '../models/receivedCommandV1.ts';

import { accountAggregate } from './accountAggregate.ts';

export const accountV1 = makeAggregate({
  definition: accountAggregate,
  version: 1,
  models: { receivedCommand: receivedCommandV1 },
  contracts: { receiveCommand: receiveCommandV1 },
  extensions: { receiveCommand: receiveCommandExtensionV1 },
  actors: {
    viewer: viewerV1,
    auditor: accountAuditorV1,
  },

  external: {},
});
