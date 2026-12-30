import { makeAggregate } from '@zerospin/core/aggregate/make/makeAggregate';

import { accountAggregate } from '../declarations/aggregates/accountAggregate.ts';
import { accountV1 as nativeAccountV1 } from '../native-system-api/accountV1.ts';

export const accountV1 = makeAggregate({
  definition: accountAggregate,
  version: 1,
  models: nativeAccountV1.models,
  actors: {},
  api: nativeAccountV1.api,
});
