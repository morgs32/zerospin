import * as sdk from '@zerospin/sdk';
import { Effect } from 'effect';

import { sessionV1 } from './sessionV1.ts';

export const revokeSessionV1 = sdk.makeContract({
  definition: sdk.defineServiceContract('revokeSession'),
  version: 1,
  payload: { tokenDigest: sdk.primitives.text() },
  models: { session: { model: sessionV1, fields: ['tokenDigest'] } },
  operations: { delete: sessionV1.operations.delete },
  program: Effect.fn('auth.revokeSession')(function* (props) {
    const { payload, db, operations } = props;
    const existing = yield* db.findFirst(sessionV1, {
      where: { tokenDigest: { eq: payload.tokenDigest } },
    });
    if (existing) yield* operations.delete({ resourceId: existing.id });
  }),
});
