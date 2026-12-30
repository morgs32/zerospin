/* oxlint-disable react-hooks/rules-of-hooks -- Effect Context service use is not a React hook. */
import { defineServiceContract } from '@zerospin/core/contracts/defineServiceContract';
import { makeContinuation } from '@zerospin/core/contracts/make/makeContinuation';
import { makeExternalContract } from '@zerospin/core/contracts/make/makeExternalContract';
import { ContractError } from '@zerospin/error';
import * as Effect from 'effect/Effect';

import { ReceiptDelivery } from './ReceiptDelivery.ts';
import { receiptV1, sendExternalReceiptDefinitionV1 } from './receiptV1.ts';

export const recordReceiptDelivery = makeContinuation({
  definition: defineServiceContract('recordReceiptDelivery'),
  version: 1,
  continues: sendExternalReceiptDefinitionV1,
  models: {
    receipt: {
      model: receiptV1,
      fields: [
        'createdAt',
        'updatedAt',
        'recipient',
        'deliveryState',
        'providerReference',
        'failureMessage',
      ],
    },
  },
  operations: { updateReceipt: receiptV1.operations.update },
  failures: {
    staleReceipt: ContractError.schema({ code: 'receipt-not-pending' }),
  },
  program: Effect.fn('recordReceiptDelivery.program')(function* ({
    commandId,
    db,
    payload,
    outcome,
    operations,
    failures,
  }) {
    const receipt = yield* db.findFirst(receiptV1, {
      where: { id: { eq: payload.receiptId } },
    });
    if (
      receipt === undefined ||
      receipt.recipient !== payload.recipient ||
      receipt.deliveryState !== 'pending'
    ) {
      return yield* failures.staleReceipt.make();
    }
    yield* operations.updateReceipt({
      resourceId: receipt.id,
      attributes: {
        deliveryState: outcome._tag === 'Success' ? 'sent' : 'failed',
        providerReference:
          outcome._tag === 'Success' ? outcome.success.reference : null,
        failureMessage:
          outcome._tag === 'Failure' ? outcome.failure.message : null,
        continuationCommandId: commandId,
      },
    });
  }),
});

export const sendExternalReceiptV1 = makeExternalContract({
  definition: sendExternalReceiptDefinitionV1,
  request: ({ payload }) => ReceiptDelivery.use(deliver => deliver(payload)),
  continuation: recordReceiptDelivery,
});
