import { upgradeActor } from '@zerospin/core/actor/upgradeActor';

import { readerV2 } from './readerV2.ts';

export const readerV3 = upgradeActor({
  from: readerV2,
  deprecated: { contracts: { reserve: null } },
  guards: { reserve: null },
  selections: { reservation: null },
});
