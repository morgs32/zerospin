import { makeService } from '@zerospin/core/service/make/makeService';
import * as Effect from 'effect/Effect';
import * as Layer from 'effect/Layer';

import { ReceiptDelivery } from './ReceiptDelivery.ts';
import { receiptsSystemActorV1 } from './receiptsSystemActorV1.ts';
import { receiptsService, receiptV1 } from './receiptV1.ts';
import {
  recordReceiptDelivery,
  sendExternalReceiptV1,
} from './sendExternalReceiptV1.ts';

export const receiptsServiceReleaseV1 = makeService({
  definition: receiptsService,
  version: 1,
  layer: Layer.succeed(ReceiptDelivery, ({ receiptId }) =>
    Effect.succeed({ reference: `mail:${receiptId}` }),
  ),
  models: { receipt: receiptV1 },
  actors: {
    system: receiptsSystemActorV1,
  },
  contracts: { recordReceiptDelivery },
  external: { sendExternalReceipt: sendExternalReceiptV1 },
});
