import { makeQueryDbVersion } from '@zerospin/sdk';
import { defineServiceActor, makeActor } from '@zerospin/sdk/server';
import * as Effect from 'effect/Effect';

/* oxlint-disable eslint/no-restricted-imports -- Use Team Chatroom authorization and invitation declarations. */
import { authentication } from '../../src/zerospin/authenticate.ts';
import { teamInvitationV1 } from '../../src/zerospin/models/teamInvitationV1.ts';
/* oxlint-enable eslint/no-restricted-imports */

import { directorySearchV1 } from './directorySearchV1.ts';
import { readInvitation } from './readInvitationV1.ts';

const db = makeQueryDbVersion(directorySearchV1);
export const directoryReaderV1 = makeActor({
  definition: defineServiceActor({ name: 'directoryReader' }),
  version: 1,
  authentication,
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
