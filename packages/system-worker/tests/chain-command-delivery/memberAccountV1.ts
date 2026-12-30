import { makeAggregate } from '@zerospin/core/aggregate/make/makeAggregate';

import { accountAggregate } from '../declarations/aggregates/accountAggregate.ts';
import { receivedCommandV1 } from '../declarations/models/receivedCommandV1.ts';

import { member } from './memberV1.ts';
import { updateExtension } from './updateV1.ts';

export const memberAccountV1 = makeAggregate({
  definition: accountAggregate,
  version: 1,
  models: { receivedCommand: receivedCommandV1 },
  extensions: { update: updateExtension },
  actors: { member },
});
