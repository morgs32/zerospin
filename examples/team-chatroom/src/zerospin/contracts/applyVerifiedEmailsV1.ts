import * as sdk from '@zerospin/sdk';
import * as Effect from 'effect/Effect';

import { addressId, addressV1 } from '../models/addressV1.ts';
import { emailCheckV1 } from '../models/emailCheckV1.ts';
import { invitationActionV1 } from '../models/invitationActionV1.ts';

import { applyAction } from './applyAction.ts';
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
    invitationAction: {
      model: invitationActionV1,
      fields: [
        'userId',
        'status',
        'teamId',
        'invitationId',
        'targetEmail',
        'action',
      ],
    },
  },
  operations: {
    updateCheck: emailCheckV1.operations.update,
    createAddress: addressV1.operations.create,
    updateAddress: addressV1.operations.update,
    updateAction: invitationActionV1.operations.update,
    applyAction,
  },
  program: Effect.fn('applyVerifiedEmails')(function* ({
    db,
    operations,
    payload,
  }) {
    const { userId, revision, observation, actionId } = payload;
    const check = yield* db.findFirst(emailCheckV1, {
      where: { id: { eq: sdk.prefixId(emailCheckV1, userId) } },
    });
    const current = check?.revision === revision && check.status === 'pending';
    const emails = new Set(
      observation?.emails
        .map(email => email.trim().toLowerCase())
        .filter(Boolean),
    );

    // Only the newest check can change discovery. Keep the address itself
    // so an offer still references it after the user removes verification.
    if (current) {
      yield* operations.updateCheck({
        resourceId: check.id,
        attributes: { status: observation === null ? 'failed' : 'ready' },
      });
      if (observation !== null) {
        const { observedAt } = observation;
        const previous = yield* db.findMany(addressV1, {
          where: { userId: { eq: userId } },
        });
        for (const row of previous) {
          if (
            !emails.has(row.email) &&
            (row.observedAt === null || row.observedAt <= observedAt)
          ) {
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
          } else if (
            row.observedAt !== null &&
            (row.observedAt > observedAt ||
              (row.observedAt === observedAt && row.userId !== userId))
          ) {
            // A different account can verify a transferred address while this
            // check is in flight. Older proof cannot reclaim it or authorize a response.
            emails.delete(email);
          } else {
            yield* operations.updateAddress({
              resourceId,
              attributes: { userId, observedAt },
            });
          }
        }
      }
    }

    if (actionId === null) return;
    const row = yield* db.findFirst(invitationActionV1, {
      where: { id: { eq: actionId } },
    });
    if (row?.status !== 'verifying' || row.userId !== userId) return;
    if (!current || observation === null) {
      return yield* operations.updateAction({
        resourceId: actionId,
        attributes: { status: 'failed' },
      });
    }
    if (row.targetEmail === null || !emails.has(row.targetEmail)) {
      return yield* operations.updateAction({
        resourceId: actionId,
        attributes: { status: 'refused' },
      });
    }
    yield* operations.updateAction({
      resourceId: actionId,
      attributes: { status: 'pending' },
    });
    yield* operations.applyAction({
      aggregateId: row.teamId,
      payload: {
        invitationId: row.invitationId,
        actionId: row.id,
        userId,
        action: row.action,
        verifiedEmail: row.targetEmail,
        observedAt: observation.observedAt,
      },
    });
  }),
});
