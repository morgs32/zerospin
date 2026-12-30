import * as sdk from '@zerospin/sdk';
import * as server from '@zerospin/sdk/server';
import * as Effect from 'effect/Effect';

import { orderV1 } from '../models/order/OrderV1';

import { createExternalTrackingLabelDefinitionV1 } from './createExternalTrackingLabelDefinitionV1';

export const applyTrackingLabelV1 = server.makeContinuation({
  definition: sdk.defineServiceContract('applyTrackingLabel'),
  version: 1,
  continues: createExternalTrackingLabelDefinitionV1,
  models: {
    order: {
      model: orderV1,
      fields: ['paymentState', 'labelState'],
    },
  },
  failures: {
    staleObservation: sdk.ContractError.schema({
      code: 'stale-provider-observation',
    }),
  },
  operations: { updateOrder: orderV1.operations.update },
  program: Effect.fn('applyTrackingLabelV1.program')(function* (props) {
    const { payload, outcome, db, operations, failures } = props;
    const order = yield* db.findFirst(orderV1, {
      where: { id: { eq: payload.orderId } },
    });
    if (
      !order ||
      order.paymentState !== 'paid' ||
      order.labelState !== 'requested' ||
      (outcome._tag === 'Success' && outcome.success.key !== payload.key)
    ) {
      return yield* failures.staleObservation.make({
        message: 'The paid order no longer matches this label request.',
      });
    }
    if (outcome._tag === 'Failure') {
      yield* operations.updateOrder({
        resourceId: order.id,
        attributes: { labelState: 'reconciliation-required' },
      });
      return;
    }
    yield* operations.updateOrder({
      resourceId: order.id,
      attributes: {
        labelState: 'ready',
        labelReference: outcome.success.labelReference,
        trackingNumber: outcome.success.trackingNumber,
        trackingStatus: outcome.success.status,
      },
    });
  }),
});
