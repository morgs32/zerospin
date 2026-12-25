import { makeActor } from '@zerospin/core/actor/makeActor';
import { makeQueryDbVersion } from '@zerospin/core/models/make/makeQueryDbVersion';
import { defineServiceActor } from '@zerospin/core/serviceActor/defineServiceActor';

import { receiptV1 } from './receiptV1.ts';
import { requestReceiptV1 } from './requestReceiptV1.ts';

const db = makeQueryDbVersion({ models: { receipt: receiptV1 } });
export const receiptsSystemActorV1 = makeActor({
  definition: defineServiceActor({ name: 'system' }),
  version: 1,
  db,
  selections: { receipt: db.findMany(db.models.receipt) },
  contracts: { requestReceipt: requestReceiptV1 },
});
