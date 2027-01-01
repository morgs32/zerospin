import * as sdk from '@zerospin/sdk';
import * as Effect from 'effect/Effect';

import { organizationDefinition } from '../selection/organizationV1.ts';

import { writeOrdinaryMessageV1 } from './writeOrdinaryMessageV1.ts';

export const recordOrdinaryMessagesV1 = sdk.makeContract({
  definition: sdk.defineAggregateContract('recordOrdinaryMessages'),
  version: 1,
  payload: { peer: sdk.primitives.text() },
  operations: {
    write: sdk.makeCommandOperation({
      destination: { aggregate: organizationDefinition, version: 7 },
      contract: writeOrdinaryMessageV1,
    }),
  },
  program: ({ operations, aggregateId, payload }) =>
    Effect.gen(function* () {
      yield* operations.write({
        aggregateId,
        payload: { suffix: 'same', body: 'Same Organization' },
      });
      yield* operations.write({
        aggregateId: payload.peer,
        payload: { suffix: 'peer', body: 'Peer Organization' },
      });
    }),
});
