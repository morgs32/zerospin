import { makeConfig } from '@zerospin/core/system/make/makeConfig';
import { makeSystem } from '@zerospin/core/system/make/makeSystem/makeSystem';

import { accountV1 } from '../aggregate-time/accountV1.ts';
import { accountV2 } from '../aggregate-time/accountV2.ts';

export const system = makeSystem({
  name: 'service-publication',
  aggregates: { account: { releases: { 1: accountV1, 2: accountV2 } } },
  services: {},
});

// oxlint-disable-next-line import/no-default-export -- The Workerd fixture loader imports the default config.
export default makeConfig({ system });
