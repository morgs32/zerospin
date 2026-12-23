import { makeServiceRelease } from '@zerospin/core/service/make/makeServiceRelease';

import { recordServiceValueV2 } from './recordServiceValueV2.ts';

export const historyV2 = makeServiceRelease(
  { name: 'history' },
  { version: 2, models: {}, system: { recordValue: recordServiceValueV2 } },
);
