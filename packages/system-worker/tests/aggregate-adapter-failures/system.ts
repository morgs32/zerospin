import { makeConfig } from '@zerospin/core/system/make/makeConfig';
import { makeSystem } from '@zerospin/core/system/make/makeSystem/makeSystem';

// oxlint-disable-next-line eslint/no-restricted-imports -- Canonical replay exercises the actual Game release.
import { aggregateRelease as gameV1 } from '../../../../examples/tic-tac-toe/src/gameAggregateReleaseV1.ts';
// oxlint-disable-next-line eslint/no-restricted-imports -- Snapshot replay uses the actual example releases.
import { gameReleaseV2 } from '../../../../examples/tic-tac-toe/src/gameAggregateReleaseV2.ts';
// oxlint-disable-next-line eslint/no-restricted-imports -- Snapshot replay uses the actual example releases.
import { gameReleaseV3 } from '../../../../examples/tic-tac-toe/src/gameAggregateReleaseV3.ts';
import { reservationsV2 } from '../chain-command-delivery/reservationsV2.ts';

import { accountV1 } from './accountV1.ts';
import { accountV2 } from './accountV2.ts';
import { pinnedRebuildRelease } from './checkoutRebuildV2.ts';
import { pinnedOlderRelease, stableOlderRelease } from './checkoutV1.ts';
import { pinnedNewerRelease } from './checkoutV2.ts';
import { paymentReviewer } from './paymentReviewerV1.ts';

export const system = makeSystem({
  name: 'service-publication',

  aggregates: {
    account: { releases: { 1: accountV1, 2: accountV2 } },
    game: {
      releases: { 1: gameV1, 2: gameReleaseV2, 3: gameReleaseV3 },
    },
  },
  services: {},
});

// oxlint-disable-next-line import/no-default-export -- The production config alias supplies this scenario's System.
export default makeConfig({
  system,
});

const reservations = { releases: { 2: reservationsV2 } } as const;

export function pinnedOlderConfig() {
  return makeConfig({
    system: makeSystem({
      name: 'service-publication',
      aggregates: { checkout: { releases: { 1: pinnedOlderRelease } } },
      services: { reservations },
    }),
  });
}

export function pinnedStableConfig() {
  return makeConfig({
    system: makeSystem({
      name: 'service-publication',
      aggregates: {
        checkout: {
          releases: { 1: stableOlderRelease, 2: pinnedNewerRelease },
          agents: { 'payment-reviewer': paymentReviewer },
        },
      },
      services: { reservations },
    }),
  });
}

export function pinnedRebuildConfig() {
  return makeConfig({
    system: makeSystem({
      name: 'service-publication',
      aggregates: {
        checkout: {
          releases: { 1: stableOlderRelease, 2: pinnedRebuildRelease },
        },
      },
      services: { reservations },
    }),
  });
}
