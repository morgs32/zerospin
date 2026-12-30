import { makeQueryDbVersion } from '@zerospin/sdk';
import { upgradeActor } from '@zerospin/sdk/server';
import * as Effect from 'effect/Effect';

// oxlint-disable-next-line eslint/no-restricted-imports -- Read the selected Team invitation declaration.
import { teamInvitationV1 } from '../../src/zerospin/models/teamInvitationV1.ts';

import { directoryReaderV1 } from './directoryReaderV1.ts';
import { invitationObservationV1 } from './invitationObservationV1.ts';

const db = makeQueryDbVersion({
  models: {
    teamInvitation: teamInvitationV1,
    invitationObservation: invitationObservationV1,
  },
});
export const directoryReaderV2 = upgradeActor({
  from: directoryReaderV1,
  version: 2,
  db,
  selections: {
    teamInvitation: db.findMany(teamInvitationV1),
    invitationObservation: db.findMany(invitationObservationV1),
  },
  guards: {
    observeInvitation: ({ db }) =>
      Effect.gen(function* () {
        const offer = yield* db.findFirst(teamInvitationV1, {});
        if (offer?.id !== 'inv_bob') {
          throw new Error('Only Bob’s invitation may be read');
        }
      }),
  },
});
