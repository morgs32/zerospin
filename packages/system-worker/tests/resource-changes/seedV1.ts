import { defineAggregateContract } from '@zerospin/core/contracts/defineAggregateContract';
import { makeContract } from '@zerospin/core/contracts/make/makeContract';
import * as Effect from 'effect/Effect';

import { organizationV1 } from '../declarations/models/organizationV1.ts';
import { repositoryV1 } from '../declarations/models/repositoryV1.ts';

export const seedV1 = makeContract({
  definition: defineAggregateContract('seed'),
  version: 1,
  payload: {},
  operations: {
    organization: organizationV1.operations.create,
    repository: repositoryV1.operations.create,
  },
  program: Effect.fn(function* ({ operations }) {
    yield* operations.organization({
      resourceId: 'org_one',
      attributes: { admin: 'alice', accepts: true },
    });
    for (let index = 100; index <= 200; index++) {
      yield* operations.repository({
        resourceId: `rep_${index}`,
        attributes: { ownerId: 'org_one', name: String(index) },
      });
    }
  }),
});
