import * as sdk from '@zerospin/sdk';
import * as Effect from 'effect/Effect';

import { membershipV1 } from '../models/membershipV1.ts';
import { teamDigestV1 } from '../models/teamDigestV1.ts';

export const publishTeamDigestV1 = sdk.makeContract({
  definition: sdk.defineAggregateContract('publishTeamDigest'),
  version: 1,
  payload: {
    recipientId: sdk.primitives.text({ nullable: true }),
    throughIndex: sdk.primitives.integer(),
    messageCount: sdk.primitives.integer(),
  },
  models: {
    membership: { model: membershipV1, fields: [] },
  },
  failures: {
    notMember: sdk.ContractError.schema({ code: 'digest-member-required' }),
  },
  operations: { publish: teamDigestV1.operations.create },
  program: ({ db, operations, failures, payload }) =>
    Effect.gen(function* () {
      const { recipientId, throughIndex } = payload;
      if (recipientId !== null) {
        const member = yield* db.findFirst(membershipV1, {
          where: { id: { eq: sdk.prefixId(membershipV1, recipientId) } },
        });
        if (!member) {
          return yield* failures.notMember.make({
            message: 'A digest recipient must be a current Team member.',
          });
        }
      }
      yield* operations.publish({
        resourceId: sdk.prefixId(
          teamDigestV1,
          recipientId === null
            ? `team/${throughIndex}`
            : `member/${recipientId}/${throughIndex}`,
        ),
        attributes: payload,
      });
    }),
});
