import { makeQueryDbVersion } from '@zerospin/sdk';
import { upgradeActor } from '@zerospin/sdk/server';

/* oxlint-disable eslint/no-restricted-imports -- The Organization Actor uses the bundled membership and message models. */
import { membershipV1 } from '../../src/zerospin/models/membershipV1.ts';
import { messageV1 } from '../../src/zerospin/models/messageV1.ts';
/* oxlint-enable eslint/no-restricted-imports */

import { exposed as profile } from './exposedProfileV1.ts';
import { gapMemberV1 } from './gapMemberV1.ts';
import { sendDuringGapV2 } from './sendDuringGapV2.ts';

const db = makeQueryDbVersion({
  models: { membership: membershipV1, message: messageV1, profile },
});

export const gapMemberV2 = upgradeActor({
  from: gapMemberV1,
  version: 2,
  db,
  selections: { profile: db.findMany(profile) },
  contracts: { sendDuringGap: sendDuringGapV2 },
});
