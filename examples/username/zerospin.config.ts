import { makeConfig } from '@zerospin/core/system/make/makeConfig';

import { system } from './src/system';

export const ownerReleaseSources = {
  services: {
    assets: { 1: { module: './src/assets/assetsV1.ts', export: 'assetsV1' } },
  },
  aggregates: {
    user: {
      2: { module: './src/userAggregateV2.ts', export: 'userAggregateV2' },
      1: { module: './src/userAggregateV1.ts', export: 'userAggregateV1' },
    },
  },
};

export default makeConfig({ system, systemId: 'sys_username' });
