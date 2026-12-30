import { upgradeService } from '@zerospin/core/service/make/makeService';

import { hostingV1 } from './hostingV1.ts';

export const hostingV2 = upgradeService({ rebuildFrom: hostingV1, version: 2 });
