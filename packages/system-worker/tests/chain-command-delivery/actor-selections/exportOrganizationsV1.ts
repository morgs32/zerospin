import { defineServiceContract } from '@zerospin/core/contracts/defineServiceContract';
import { makeContract } from '@zerospin/core/contracts/make/makeContract';
import { primitives } from '@zerospin/shapes';
import * as Effect from 'effect/Effect';

import { organizationV1 } from '../../declarations/models/organizationV1.ts';
import { authentication } from '../../declarations/repositoryAuthentication.ts';

import {
  exportedOrganizations,
  organizationExportV1,
} from './organizationExportV1.ts';

export const exportOrganizationsV1 = makeContract({
  definition: defineServiceContract('exportOrganizations'),
  version: 1,
  payload: {
    resourceId: primitives.id({ abbreviation: 'oex' }),
    requestedBy: authentication.identity.userId,
  },
  models: { organization: { model: organizationV1, fields: ['admin'] } },
  operations: { create: organizationExportV1.operations.create },
  result: exportedOrganizations,
  program: Effect.fn('exportOrganizations')(function* ({
    db,
    operations,
    payload: { resourceId, requestedBy },
  }) {
    const organizations = yield* db.findMany(organizationV1);
    yield* operations.create({
      resourceId,
      attributes: { requestedBy, organizations },
    });
    return organizations;
  }),
});
