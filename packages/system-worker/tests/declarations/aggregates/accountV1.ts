import { makeAggregate } from '@zerospin/core/aggregate/make/makeAggregate';

import { accountAuditorV1 } from '../aggregateActors/accountAuditorV1.ts';
import { viewerV1 } from '../aggregateActors/viewerV1.ts';

import { accountAggregate } from './accountAggregate.ts';
import { accountSystemActorV1 } from './accountSystemActorV1.ts';

export const accountV1 = makeAggregate({
  definition: accountAggregate,
  version: 1,
  models: {},
  actors: {
    system: accountSystemActorV1,
    viewer: viewerV1,
    auditor: accountAuditorV1,
  },

  external: {},
});
