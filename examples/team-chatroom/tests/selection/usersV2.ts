import { upgradeService } from '@zerospin/sdk/server';

// oxlint-disable-next-line eslint/no-restricted-imports -- Keep the existing Team subscription on the Users branch.
import { usersV1 } from '../../src/zerospin/usersV1.ts';

export const usersV2 = upgradeService({ branchFrom: usersV1, version: 2 });
