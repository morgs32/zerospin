import { makeQueryDbVersion } from '@zerospin/sdk';
import { defineServiceActor, makeActor } from '@zerospin/sdk/server';
import * as Effect from 'effect/Effect';

// oxlint-disable-next-line eslint/no-restricted-imports -- Read the selected Team invitation declaration.
import { teamInvitationV1 } from '../../src/zerospin/models/teamInvitationV1.ts';

import { directorySearchV1 } from './directorySearchV1.ts';
import { readInvitation } from './readInvitationV1.ts';

const db = makeQueryDbVersion(directorySearchV1);
export const directorySystem = makeActor({
  definition: defineServiceActor({ name: 'system' }),
  version: 1,
  db,
  selections: { teamInvitation: db.findMany(teamInvitationV1) },
  contracts: { readInvitation },
  guards: {
    readInvitation: ({ db }) =>
      Effect.gen(function* () {
        const offer = yield* db.findFirst(teamInvitationV1, {});
        if (offer?.aggregateId !== 'red' || offer.resource.id !== 'inv_bob') {
          throw new Error('Only Red’s invitation for Bob may be read');
        }
      }),
  },
});
