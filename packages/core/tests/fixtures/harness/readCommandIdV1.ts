import { defineServiceContract } from '@zerospin/core/contracts/defineServiceContract';
import { makeContract } from '@zerospin/core/contracts/make/makeContract';
import { Effect, Schema } from 'effect';

import { messageV1 } from '../messageV1.ts';

export const readCommandIdV1 = makeContract({
  definition: defineServiceContract('readCommandId'),
  version: 1,
  payload: {},
  result: Schema.String,
  models: { message: { model: messageV1, fields: [] } },
  operations: { create: messageV1.operations.create },
  program: ({ db, operations }) =>
    Effect.gen(function* () {
      const queued = yield* db.findFirst(messageV1, {
        where: { id: 'msg_inbox' },
      });
      if (!queued) {
        yield* operations.create({
          resourceId: 'msg_inbox',
          attributes: { author: 'reader', body: 'inbox opened' },
        });
      }
      return 'executed';
    }),
});
