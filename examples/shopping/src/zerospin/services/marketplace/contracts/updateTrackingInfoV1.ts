import * as sdk from '@zerospin/sdk';
import * as Effect from 'effect/Effect';
import * as Schema from 'effect/Schema';

import { order } from '../models/order/order';
import { orderV1 } from '../models/order/OrderV1';

import { refreshExternalTrackingInfoDefinitionV1 } from './refreshExternalTrackingInfoDefinitionV1';

const TrackingRefreshData = Schema.Struct({
  orderId: Schema.TemplateLiteral(['ord_', Schema.String]),
  labelReference: Schema.String,
  sequence: Schema.Number,
});
const RequestedTrackingRefresh = sdk.ZerospinSuccess.schema({
  code: 'tracking-refresh-requested',
  data: TrackingRefreshData,
});
const PendingTrackingRefresh = sdk.ZerospinSuccess.schema({
  code: 'tracking-refresh-pending',
  data: TrackingRefreshData,
});
const UpdateTrackingInfoResult = Schema.Union([
  RequestedTrackingRefresh,
  PendingTrackingRefresh,
]);

export const updateTrackingInfoV1 = sdk.makeContract({
  definition: sdk.defineServiceContract('updateTrackingInfo'),
  version: 1,
  payload: { orderId: sdk.modelId({ model: order }) },
  models: {
    order: {
      model: orderV1,
      fields: [
        'paymentState',
        'labelState',
        'labelReference',
        'trackingRefreshSequence',
        'trackingRefreshPending',
      ],
    },
  },
  operations: {
    updateOrder: orderV1.operations.update,
    updateTrackingInfo:
      refreshExternalTrackingInfoDefinitionV1.externalOperation,
  },
  result: UpdateTrackingInfoResult,
  failures: {
    unavailable: sdk.ContractError.schema({
      code: 'tracking-label-unavailable',
    }),
  },
  program: Effect.fn('updateTrackingInfoV1.program')(function* (props) {
    const { payload, db, failures, operations } = props;
    const order = yield* db.findFirst(orderV1, {
      where: { id: { eq: payload.orderId } },
    });
    if (
      !order ||
      order.paymentState !== 'paid' ||
      order.labelState !== 'ready' ||
      !order.labelReference
    ) {
      return yield* failures.unavailable.make({
        message: 'Tracking refresh requires a ready label on a paid order.',
      });
    }
    const labelReference = order.labelReference;
    if (order.trackingRefreshPending) {
      return PendingTrackingRefresh.make({
        data: {
          orderId: order.id,
          labelReference,
          sequence: order.trackingRefreshSequence,
        },
      });
    }
    const sequence = order.trackingRefreshSequence + 1;
    yield* operations.updateOrder({
      resourceId: order.id,
      attributes: {
        trackingRefreshSequence: sequence,
        trackingRefreshPending: true,
      },
    });
    yield* operations.updateTrackingInfo({
      payload: {
        orderId: order.id,
        labelReference,
        sequence,
        key: `shopping:${order.id}:refresh:${sequence}`,
      },
    });
    return RequestedTrackingRefresh.make({
      data: { orderId: order.id, labelReference, sequence },
    });
  }),
});
