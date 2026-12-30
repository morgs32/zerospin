import { defineAggregateActor, makeActor } from '@zerospin/sdk/server';

// oxlint-disable-next-line eslint/no-restricted-imports -- Capture the original Team Chatroom relation before subscription.
import { messageV1 } from '../../src/zerospin/models/messageV1.ts';

import { attachmentsV1 } from './attachmentsV1.ts';

const { db } = attachmentsV1;
export const joiningReaderV1 = makeActor({
  definition: defineAggregateActor({ name: 'reader' }),
  version: 1,
  db,
  exposedModels: { message: messageV1 },
  selections: {
    message: db.findMany(messageV1, { where: { attachments: true } }),
  },
});
