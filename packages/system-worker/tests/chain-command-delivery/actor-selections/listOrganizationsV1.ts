import { defineServiceContract } from '@zerospin/core/contracts/defineServiceContract';
import { makeContract } from '@zerospin/core/contracts/make/makeContract';
import * as Effect from 'effect/Effect';
import * as Schema from 'effect/Schema';

import { organizationV1 } from '../../declarations/models/organizationV1.ts';

export const listOrganizationsV1 = makeContract({
  definition: defineServiceContract('listOrganizations'),
  version: 1,
  payload: {},
  models: { organization: { model: organizationV1, fields: ['admin'] } },
  result: Schema.Array(
    Schema.Struct({ id: Schema.String, admin: Schema.String }),
  ),
  program: Effect.fn('listOrganizations')(function* (props) {
    const { db } = props;
    return yield* db.findMany(organizationV1);
  }),
});
