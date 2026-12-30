import * as sdk from '@zerospin/sdk';
import * as Effect from 'effect/Effect';
import * as Schema from 'effect/Schema';

import { order } from '../models/order/order';
import { orderV1 } from '../models/order/OrderV1';

import { createExternalTrackingLabelDefinitionV1 } from './createExternalTrackingLabelDefinitionV1';

const CreateTrackingLabelResult = Schema.Struct({
  orderId: Schema.TemplateLiteral(['ord_', Schema.String]),
  reserved: Schema.Boolean,
});

export const createTrackingLabelV1 = sdk.makeContract({
  definition: sdk.defineServiceContract('createTrackingLabel'),
  version: 1,
  payload: { orderId: sdk.modelId({ model: order }) },
  models: {
    order: {
      model: orderV1,
      fields: [
        'paymentState',
        'paymentKey',
        'paymentEvidence',
        'total',
        'labelState',
      ],
    },
  },
  operations: {
    updateOrder: orderV1.operations.update,
    createTrackingLabel:
      createExternalTrackingLabelDefinitionV1.externalOperation,
  },
  result: CreateTrackingLabelResult,
  failures: {
    ineligible: sdk.ContractError.schema({ code: 'order-not-paid' }),
  },
  program: Effect.fn('createTrackingLabelV1.program')(function* (props) {
    const { payload, db, failures, operations } = props;
    const order = yield* db.findFirst(orderV1, {
      where: { id: { eq: payload.orderId } },
    });
    if (
      !order ||
      order.paymentState !== 'paid' ||
      order.paymentEvidence?.state !== 'paid' ||
      order.paymentEvidence.key !== order.paymentKey ||
      order.paymentEvidence.total !== order.total
    ) {
      return yield* failures.ineligible.make({
        message:
          'Tracking labels require authoritative successful payment evidence.',
      });
    }
    if (order.labelState !== 'none') {
      return { orderId: order.id, reserved: false };
    }
    yield* operations.updateOrder({
      resourceId: order.id,
      attributes: { labelState: 'requested' },
    });
    yield* operations.createTrackingLabel({
      payload: {
        orderId: order.id,
        key: `shopping:${order.id}:label`,
      },
    });
    return { orderId: order.id, reserved: true };
  }),
});
