import { makeConfig } from '@zerospin/core/system/make/makeConfig';
import { makeSystem } from '@zerospin/core/system/make/makeSystem/makeSystem';

import { accountV1 } from './accountV1.ts';
import { accountV2 } from './accountV2.ts';
import { accountV3 } from './accountV3.ts';
import { accountV4 } from './accountV4.ts';
import { accountV5 } from './accountV5.ts';
import { accountV6 } from './accountV6.ts';
import { accountV7 } from './accountV7.ts';

export const system = makeSystem({
  name: 'service-publication',

  aggregates: {
    account: {
      releases: {
        1: accountV1,
        2: accountV2,
        3: accountV3,
        4: accountV4,
        5: accountV5,
        6: accountV6,
        7: accountV7,
      },
    },
  },
  services: {},
});

// oxlint-disable-next-line import/no-default-export -- The production config alias supplies this scenario's System.
export default makeConfig({ system });
