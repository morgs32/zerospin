import {
  makeAgentCommandRef,
  makeAggregateAgentRelease,
  makeQueryDbVersion,
} from '@zerospin/sdk';

import type { createTrackingLabelV1 } from '../aggregates/user/contracts/createTrackingLabelV1';
import type { updateTrackingInfoV1 } from '../aggregates/user/contracts/updateTrackingInfoV1';
import { purchaseV1 } from '../aggregates/user/models/purchase/PurchaseV1';
import { purchaseItemV1 } from '../aggregates/user/models/purchaseItem/PurchaseItemV1';

const db = makeQueryDbVersion({
  models: { purchase: purchaseV1, purchaseItem: purchaseItemV1 },
});

export const purchasesAgentV2 = makeAggregateAgentRelease({
  aggregateName: 'user',
  aggregateVersion: 1,
  agentVersion: 2,
  agentName: 'purchases',
  db,
  selections: {
    purchase: db.findMany(purchaseV1, {
      where: { paymentState: { eq: 'paid' } },
    }),
    purchaseItem: db.findMany(purchaseItemV1, {
      where: { purchase: true },
    }),
  },
  contracts: {
    createTrackingLabel: makeAgentCommandRef<typeof createTrackingLabelV1>(
      'createTrackingLabel',
      1,
    ),
    updateTrackingInfo: makeAgentCommandRef<typeof updateTrackingInfoV1>(
      'updateTrackingInfo',
      1,
    ),
  },
});
