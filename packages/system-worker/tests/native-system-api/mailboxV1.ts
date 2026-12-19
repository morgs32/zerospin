import { makeAggregateRelease } from '@zerospin/core/aggregate/make/makeAggregateRelease';
import * as Effect from 'effect/Effect';
import * as Schema from 'effect/Schema';

import { appendV1 } from './appendV1.ts';
import { initializeV1 } from './initializeV1.ts';
import { mailboxModelV1 } from './mailboxModelV1.ts';
import { webV1 } from './webV1.ts';

export const mailboxV1 = makeAggregateRelease(
  { name: 'mailbox' },
  {
    version: 1,
    models: { mailbox: mailboxModelV1 },
    actors: { web: webV1 },
    system: { initialize: initializeV1, append: appendV1 },
    api: {
      values: {
        input: Schema.Void,
        execute: db =>
          db
            .findFirstOrThrow(mailboxModelV1)
            .pipe(Effect.map(mailbox => mailbox.messages)),
      },
    },
  },
);
