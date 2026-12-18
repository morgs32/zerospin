import * as sdk from '@zerospin/sdk';

import { purchasesAgentV2 } from './agents/purchasesAgent';
import { reservationsAgentV1 } from './agents/reservationsAgentV1';
import { userAggregateReleaseV1 } from './aggregates/user/userAggregateReleaseV1';
import { userAggregateReleaseV2 } from './aggregates/user/userAggregateReleaseV2';
import { userAggregateReleaseV3 } from './aggregates/user/userAggregateReleaseV3';
import { marketplaceServiceReleaseV1 } from './services/marketplace/marketplaceServiceReleaseV1';
import { promotionServiceReleaseV1 } from './services/promotion/promotionServiceReleaseV1';
import { latestUserRelease } from './userReleaseSelection';

const userReleasesByLatestVersion = {
  1: { 1: userAggregateReleaseV1 },
  2: { 1: userAggregateReleaseV1, 2: userAggregateReleaseV2 },
  3: {
    1: userAggregateReleaseV1,
    2: userAggregateReleaseV2,
    3: userAggregateReleaseV3,
  },
};

export const system = sdk.makeSystem({
  name: 'shopping',
  aggregates: {
    user: {
      releases: userReleasesByLatestVersion[latestUserRelease],
      agents: { purchases: purchasesAgentV2 },
    },
  },
  services: {
    marketplace: { releases: { 1: marketplaceServiceReleaseV1 } },
    promotion: {
      releases: { 1: promotionServiceReleaseV1 },
      agents: { reservations: reservationsAgentV1 },
    },
  },
});
