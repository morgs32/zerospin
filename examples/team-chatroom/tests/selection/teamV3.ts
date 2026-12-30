import { upgradeAggregate } from '@zerospin/sdk/server';

// oxlint-disable-next-line eslint/no-restricted-imports -- Inherit the bundled Team publisher on the next release.
import { teamV2 } from '../../src/zerospin/teamV2.ts';

export const teamV3 = upgradeAggregate({ branchFrom: teamV2, version: 3 });
