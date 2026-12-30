import { makeCommandOperation } from '@zerospin/sdk';
import * as server from '@zerospin/sdk/server';

import { marketplaceService } from '../../../services/marketplace/marketplaceService';
import { placeOrder } from '../../../services/marketplace/PlaceOrderV1';

import { checkoutV1 } from './checkoutV1';
import { finishCartSubmissionV1 } from './finishCartSubmissionV1';

export const checkoutExtensionV1 = server.makeAggregateContractExtension(
  checkoutV1,
  {
    models: {},
    operations: {
      placeOrder: makeCommandOperation({
        destination: { service: marketplaceService, version: 1 },
        contract: placeOrder,
        continuation: finishCartSubmissionV1,
      }),
    },
    program: ({ payload, aggregateId, operations }) =>
      operations.placeOrder({ payload: { ...payload, userId: aggregateId } }),
  },
);
