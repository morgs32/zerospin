import { makeAggregate } from '@zerospin/core/aggregate/make/makeAggregate';

import { viewerV1 } from '../declarations/aggregateActors/viewerV1.ts';
import { accountAggregate } from '../declarations/aggregates/accountAggregate.ts';
import { receiveCommandExtensionV1 } from '../declarations/contracts/receiveCommandExtensionV1.ts';
import { receivedCommandV1 } from '../declarations/models/receivedCommandV1.ts';

export const accountV3 = makeAggregate({
  definition: accountAggregate,
  version: 3,
  actors: { viewer: viewerV1 },
  models: { receivedCommand: receivedCommandV1 },

  extensions: { receiveCommand: receiveCommandExtensionV1 },
  external: {},
});
