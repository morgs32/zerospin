import * as sdk from '@zerospin/sdk';
import * as server from '@zerospin/sdk/server';
import * as Effect from 'effect/Effect';

import { orderV1 } from '../models/order/OrderV1';

import { refreshExternalTrackingInfoDefinitionV1 } from './refreshExternalTrackingInfoDefinitionV1';

export const applyTrackingRefreshV1 = server.makeContinuation({
  definition: sdk.defineServiceContract('applyTrackingRefresh'),
  version: 1,
  continues: refreshExternalTrackingInfoDefinitionV1,
  models: {
    order: {
      model: orderV1,
      fields: [
        'paymentState',
        'labelState',
        'labelReference',
        'trackingStatus',
        'trackingRefreshSequence',
        'trackingRefreshPending',
      ],
    },
  },
  failures: {
    staleObservation: sdk.ContractError.schema({
      code: 'stale-provider-observation',
    }),
  },
  operations: { updateOrder: orderV1.operations.update },
  program: Effect.fn('applyTrackingRefreshV1.program')(function* (props) {
    const { payload, outcome, db, operations, failures } = props;
    const order = yield* db.findFirst(orderV1, {
      where: { id: { eq: payload.orderId } },
    });
    if (
      !order ||
      order.paymentState !== 'paid' ||
      order.labelState !== 'ready' ||
      !order.trackingRefreshPending ||
      order.labelReference !== payload.labelReference ||
      order.trackingRefreshSequence !== payload.sequence ||
      (outcome._tag === 'Success' &&
        (outcome.success.key !== payload.key ||
          outcome.success.labelReference !== payload.labelReference ||
          outcome.success.sequence !== payload.sequence))
    ) {
      return yield* failures.staleObservation.make({
        message:
          'Tracking evidence does not match the reserved label and refresh sequence.',
      });
    }
    yield* operations.updateOrder({
      resourceId: order.id,
      attributes: {
        trackingStatus:
          outcome._tag === 'Success'
            ? outcome.success.status
            : order.trackingStatus,
        trackingRefreshPending: false,
      },
    });
  }),
});
