import { upgradeAggregate } from '@zerospin/core/aggregate/make/makeAggregate';
import { makeAggregateContractExtension } from '@zerospin/core/contracts/makeAggregateContractExtension';
import * as Effect from 'effect/Effect';

import { accountSystemActorV3 } from './accountSystemActorV3.ts';
import { accountV2 } from './accountV2.ts';
import { counter } from './counterV1.ts';
import { createCounter } from './createCounterV1.ts';

const extendCounter = makeAggregateContractExtension(createCounter, {
  models: { counter: { model: counter, fields: ['value'] } },
  operations: { updateCounter: counter.operations.update },
  program: Effect.fn(function* ({
    commandId,
    kind,
    db,
    payload,
    operations,
    failures,
  }) {
    const row = yield* db.findFirst(counter, {
      where: { id: { eq: payload.id } },
    });
    if (
      row === undefined ||
      payload.fail ||
      (payload.id === 'ctr_good' &&
        (!commandId.startsWith('cmd_') || kind !== 'system'))
    ) {
      return yield* failures.refused.make({ message: 'Extension refused' });
    }
    yield* operations.updateCounter({
      resourceId: row.id,
      attributes: { value: row.value + 1 },
    });
  }),
});

export const accountV3 = upgradeAggregate({
  version: 3,
  rebuildFrom: accountV2,
  models: { reservation: null, counter },
  actors: {
    system: accountSystemActorV3,
  },
  contracts: { observeTime: null },
  extensions: { createCounter: extendCounter },
});
