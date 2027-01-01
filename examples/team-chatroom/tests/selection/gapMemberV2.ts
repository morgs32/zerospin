import { makeQueryDbVersion } from '@zerospin/sdk';
import { upgradeActor } from '@zerospin/sdk/server';

import { exposed as profile } from './exposedProfileV1.ts';
import { gapMemberV1 } from './gapMemberV1.ts';
import { sendDuringGapV2 } from './sendDuringGapV2.ts';

const db = makeQueryDbVersion({
  models: { ...gapMemberV1.db.models, profile },
});

export const gapMemberV2 = upgradeActor({
  from: gapMemberV1,
  version: 2,
  db,
  selections: { profile: db.findMany(profile) },
  contracts: { sendDuringGap: sendDuringGapV2 },
});
