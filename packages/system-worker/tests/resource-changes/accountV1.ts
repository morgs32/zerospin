import { makeAggregate } from '@zerospin/core/aggregate/make/makeAggregate';

import { accountAggregate } from '../declarations/aggregates/accountAggregate.ts';
import { organizationV1 } from '../declarations/models/organizationV1.ts';
import { repositoryV1 } from '../declarations/models/repositoryV1.ts';

import { readerV1 } from './readerV1.ts';
import { seedV1 } from './seedV1.ts';

export const accountV1 = makeAggregate({
  definition: accountAggregate,
  version: 1,
  models: { organization: organizationV1, repository: repositoryV1 },
  actors: { reader: readerV1 },
  contracts: { seed: seedV1 },
});
