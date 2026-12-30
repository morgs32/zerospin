import { makeAggregate } from '@zerospin/core/aggregate/make/makeAggregate';

import { viewerV1 } from '../declarations/aggregateActors/viewerV1.ts';
import { accountAggregate } from '../declarations/aggregates/accountAggregate.ts';
import { receiveCommandExtensionV1 } from '../declarations/contracts/receiveCommandExtensionV1.ts';
import { receivedCommandV1 } from '../declarations/models/receivedCommandV1.ts';

export const accountV1 = makeAggregate({
  definition: accountAggregate,
  version: 1,
  models: { receivedCommand: receivedCommandV1 },
  actors: { viewer: viewerV1 },

  extensions: { receiveCommand: receiveCommandExtensionV1 },
  external: {},
});
