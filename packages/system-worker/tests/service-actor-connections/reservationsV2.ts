import { upgradeService } from '@zerospin/core/service/make/makeService';

import { capabilityViewerV2 } from './capabilityViewerV2.ts';
import { employeeV2 } from './employeeV2.ts';
import { reservationsV1 } from './reservationsV1.ts';

export const reservationsV2 = upgradeService({
  version: 2,
  rebuildFrom: reservationsV1,
  models: { reservationNote: null },
  actors: {
    employee: employeeV2,
    capabilityViewer: capabilityViewerV2,
    authenticatedViewer: null,
  },
});
