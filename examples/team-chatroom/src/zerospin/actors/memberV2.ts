import * as sdk from '@zerospin/sdk';
import * as server from '@zerospin/sdk/server';
import { sql } from 'drizzle-orm';

import { membershipV1 } from '../models/membershipV1.ts';
import { messageAttachmentV1 } from '../models/messageAttachmentV1.ts';
import { messageV1 } from '../models/messageV1.ts';
import { teamAdminV1 } from '../models/teamAdminV1.ts';

import { memberV1 } from './memberV1.ts';

const db = sdk.makeQueryDbVersion({
  models: {
    membership: membershipV1,
    message: messageV1,
    messageAttachment: messageAttachmentV1,
    teamAdmin: teamAdminV1,
  },
});

export const memberV2 = server.upgradeActor({
  from: memberV1,
  version: 2,
  db,
  session: { exposedModels: { teamAdmin: teamAdminV1 } },
  selections: {
    teamAdmin: db.findMany(teamAdminV1, {
      where: { userId: { eq: sql.placeholder('userId') } },
    }),
  },
});
