import { defineServiceContract, makeContract } from '@zerospin/sdk';
import * as Effect from 'effect/Effect';
import * as Schema from 'effect/Schema';

// oxlint-disable-next-line eslint/no-restricted-imports -- Read the selected Team invitation declaration.
import { teamInvitationV1 } from '../../src/zerospin/models/teamInvitationV1.ts';

export const readInvitation = makeContract({
  definition: defineServiceContract('readInvitation'),
  version: 1,
  payload: {},
  result: Schema.String,
  models: {
    teamInvitation: { model: teamInvitationV1, fields: ['status'] },
  },
  operations: {},
  program: Effect.fn('readInvitation')(function* (props) {
    const { db } = props;
    const offer = yield* db.findFirst(teamInvitationV1, {});
    return offer?.status ?? 'absent';
  }),
});
