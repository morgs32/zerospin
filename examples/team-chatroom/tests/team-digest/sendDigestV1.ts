import {
  ContractError,
  defineAggregateContract,
  makeContract,
  prefixId,
} from '@zerospin/sdk';
import * as Effect from 'effect/Effect';

// oxlint-disable-next-line eslint/no-restricted-imports -- Check current membership in the fixture contract.
import { membershipV1 } from '../../src/zerospin/models/membershipV1.ts';

import { deliverDigestDefinitionV1 } from './deliverDigestDefinitionV1.ts';

export const sendDigestV1 = makeContract({
  definition: defineAggregateContract('sendDigest'),
  version: 1,
  payload: deliverDigestDefinitionV1.payload,
  models: { membership: { model: membershipV1, fields: [] } },
  failures: {
    notMember: ContractError.schema({ code: 'digest-member-required' }),
  },
  operations: { deliverDigest: deliverDigestDefinitionV1.externalOperation },
  program: ({ db, failures, payload, operations }) =>
    Effect.gen(function* () {
      if (payload.recipientId !== 'team') {
        const member = yield* db.findFirst(membershipV1, {
          where: { id: { eq: prefixId(membershipV1, payload.recipientId) } },
        });
        if (!member) {
          return yield* failures.notMember.make({
            message: 'A digest recipient must be a current Team member.',
          });
        }
      }
      yield* operations.deliverDigest({ payload });
    }),
});
