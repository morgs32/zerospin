import { makeActor } from '@zerospin/core/actor/makeActor';
import { defineAggregateActor } from '@zerospin/core/aggregateActor/defineAggregateActor';
import { makeIdentity } from '@zerospin/core/identity/makeIdentity';
import { primitives } from '@zerospin/shapes';
import { sql } from 'drizzle-orm';
import * as Effect from 'effect/Effect';
import * as Schema from 'effect/Schema';

import { organizationV1 } from '../../declarations/models/organizationV1.ts';
import { repositoryDb as db } from '../../declarations/models/repositoryDb.ts';
import { repositoryV1 } from '../../declarations/models/repositoryV1.ts';

import { aggregateTransferV1 } from './aggregateTransferV1.ts';

export const employeeV1 = makeActor({
  definition: defineAggregateActor({ name: 'employee' }),
  version: 1,
  db,
  authentication: {
    identity: makeIdentity({
      employee: primitives.text(),
      organization: primitives.text(),
      department: primitives.text(),
    }),
    credentialsSchema: Schema.String,
    authenticate: ({ credentials }) =>
      Effect.succeed({
        identity: {
          employee: credentials,
          organization:
            credentials === 'carol' ? 'org_destination' : 'org_source',
          department: 'first',
        },
        claims: {},
      }),
  },
  exposedModels: { repository: repositoryV1 },
  session: {},
  contracts: { transfer: aggregateTransferV1 },
  selections: {
    repository: db.findMany(repositoryV1, {
      where: {
        ownerId: { eq: sql.placeholder('organization') },
        name: { eq: sql.placeholder('department') },
        owner: { admin: { eq: sql.placeholder('aggregateId') } },
      },
    }),
    organization: db.findMany(organizationV1, {
      where: { admin: { eq: sql.placeholder('employee') } },
    }),
  },
});
