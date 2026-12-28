import * as sdk from '@zerospin/sdk';
import * as Effect from 'effect/Effect';

import { profile } from './profileV1.ts';

export const saveProfile = sdk.makeContract({
  definition: sdk.defineServiceContract('saveProfile'),
  version: 1,
  payload: {
    organizationId: sdk.primitives.text(),
    username: sdk.primitives.text(),
  },
  models: {
    profile: { model: profile, fields: ['organizationId', 'username'] },
  },
  operations: {
    create: profile.operations.create,
    update: profile.operations.update,
  },
  program: Effect.fn('saveProfile')(function* (props) {
    const { db, operations, payload } = props;
    const resourceId = sdk.prefixId(profile, payload.organizationId);
    const existing = yield* db.findFirst(profile, {
      where: { id: { eq: resourceId } },
    });
    if (!existing) {
      yield* operations.create({ resourceId, attributes: payload });
    } else if (existing.username !== payload.username) {
      yield* operations.update({ resourceId, attributes: payload });
    }
  }),
});
