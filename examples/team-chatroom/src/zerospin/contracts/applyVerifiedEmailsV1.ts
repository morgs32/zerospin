import * as sdk from '@zerospin/sdk';
import * as Effect from 'effect/Effect';

import { addressId, addressV1 } from '../models/addressV1.ts';
import { emailCheckV1 } from '../models/emailCheckV1.ts';
import { verifiedEmailSet } from '../verifiedEmailSet.ts';

import { readVerifiedEmailsDefinitionV1 } from './readVerifiedEmailsDefinitionV1.ts';

export const applyVerifiedEmailsV1 = sdk.makeContract({
  definition: sdk.defineServiceContract('applyVerifiedEmails'),
  version: 1,
  payload: {
    ...readVerifiedEmailsDefinitionV1.payload,
    observation: sdk.primitives.json({
      schema: readVerifiedEmailsDefinitionV1.response,
      nullable: true,
    }),
  },
  models: {
    emailCheck: { model: emailCheckV1, fields: ['revision', 'status'] },
    address: { model: addressV1, fields: ['email', 'userId', 'observedAt'] },
  },
  operations: {
    updateCheck: emailCheckV1.operations.update,
    createAddress: addressV1.operations.create,
    updateAddress: addressV1.operations.update,
  },
  program: Effect.fn('applyVerifiedEmails')(function* (props) {
    const { db, operations, payload } = props;
    const { userId, revision, observation } = payload;
    const check = yield* db.findFirst(emailCheckV1, {
      where: { id: { eq: sdk.prefixId(emailCheckV1, userId) } },
    });
    if (check?.revision !== revision || check.status !== 'pending') return;
    yield* operations.updateCheck({
      resourceId: check.id,
      attributes: { status: observation === null ? 'failed' : 'ready' },
    });
    if (observation === null) return;
    const { observedAt } = observation;
    const emails = verifiedEmailSet(observation.emails);

    // Keep the last observation time even when verification is lost. A late
    // check from the previous owner cannot reclaim a transferred address.
    const previous = yield* db.findMany(addressV1, {
      where: { userId: { eq: userId } },
    });
    for (const row of previous) {
      if (!emails.has(row.email) && row.observedAt <= observedAt) {
        yield* operations.updateAddress({
          resourceId: row.id,
          attributes: { userId: null, observedAt },
        });
      }
    }
    for (const email of emails) {
      const resourceId = addressId(email);
      const row = yield* db.findFirst(addressV1, {
        where: { id: { eq: resourceId } },
      });
      if (!row) {
        yield* operations.createAddress({
          resourceId,
          attributes: { email, userId, observedAt },
        });
      } else if (row.observedAt < observedAt) {
        yield* operations.updateAddress({
          resourceId,
          attributes: { userId, observedAt },
        });
      }
    }
  }),
});
