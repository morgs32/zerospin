import { upgradeService } from '@zerospin/sdk/server';

import { usersV1 } from './usersV1.ts';

export const usersV2 = upgradeService({ branchFrom: usersV1, version: 2 });
