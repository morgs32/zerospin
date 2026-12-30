import { makeActor } from '@zerospin/core/actor/makeActor';
import { defineAggregateActor } from '@zerospin/core/aggregateActor/defineAggregateActor';
import { makeQueryDbVersion } from '@zerospin/core/models/make/makeQueryDbVersion';

import { makeFinishCheckout } from './finishCheckoutV1.ts';
import { payment } from './paymentV1.ts';
import { settleCheckout } from './settleCheckoutV1.ts';
export function makeCheckoutSystemActorV1() {
  const db = makeQueryDbVersion({ models: { payment } });
  const finishCheckout = makeFinishCheckout();
  return makeActor({
    definition: defineAggregateActor({ name: 'system' }),
    version: 1,
    db,
    selections: { payment: db.findMany(db.models.payment) },
    contracts: { finishCheckout, settleCheckout },
  });
}
