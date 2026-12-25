import { upgradeAggregate } from '@zerospin/core/aggregate/make/makeAggregate';
import { makeAggregateContractExtension } from '@zerospin/core/contracts/makeAggregateContractExtension';
import * as Effect from 'effect/Effect';

import { accountSystemActorV6 } from './accountSystemActorV6.ts';
import { accountV5 } from './accountV5.ts';
import { counter } from './counterV1.ts';
import { createCounter } from './createCounterV1.ts';
import { recordSentCounter } from './recordSentCounterV1.ts';
import { external } from './sendCounterDefinitionV1.ts';
import { sendCounter } from './sendCounterV1.ts';

const extendCounterV6 = makeAggregateContractExtension(createCounter, {
  models: { counter: { model: counter, fields: ['value'] } },
  operations: {
    updateCounter: counter.operations.update,
    sendCounter: external.externalOperation,
  },
  program: Effect.fn(function* ({ db, payload, operations, failures }) {
    const row = yield* db.findFirst(counter, {
      where: { id: { eq: payload.id } },
    });
    if (row === undefined || !payload.fail) {
      return yield* failures.refused.make({
        message: 'Target extension refused',
      });
    }
    yield* operations.updateCounter({
      resourceId: row.id,
      attributes: { value: row.value + 10 },
    });
    yield* operations.sendCounter({ payload: { id: payload.id } });
  }),
});
export const accountV6 = upgradeAggregate({
  version: 6,
  rebuildFrom: accountV5,
  actors: {
    system: accountSystemActorV6,
  },
  extensions: { createCounter: extendCounterV6 },
  external: { sendCounter },
  contracts: { recordSentCounter },
});
