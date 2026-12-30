import * as sdk from '@zerospin/sdk';
import * as Effect from 'effect/Effect';
import * as Schema from 'effect/Schema';

// oxlint-disable-next-line eslint/no-restricted-imports -- Read the selected Team invitation declaration.
import { teamInvitationV1 } from '../../src/zerospin/models/teamInvitationV1.ts';

import {
  invitationObservation,
  invitationObservationV1,
} from './invitationObservationV1.ts';

export const observeInvitation = sdk.makeContract({
  definition: sdk.defineServiceContract('observeInvitation'),
  version: 1,
  payload: { observationId: sdk.modelId({ model: invitationObservation }) },
  result: Schema.String,
  models: {
    teamInvitation: { model: teamInvitationV1, fields: ['status'] },
  },
  operations: { observe: invitationObservationV1.operations.create },
  program: Effect.fn('observeInvitation')(function* ({
    db,
    operations,
    payload,
  }) {
    const offer = yield* db.findFirst(teamInvitationV1, {});
    if (!offer) return 'absent';
    yield* operations.observe({
      resourceId: payload.observationId,
      attributes: { invitationId: offer.id, status: offer.status },
    });
    return offer.status;
  }),
});
