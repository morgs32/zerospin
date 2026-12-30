import { Unrecorded } from '@zerospin/core/actor/Unrecorded';
import { upgradeActor } from '@zerospin/core/actor/upgradeActor';
import { sql } from 'drizzle-orm';
import * as Effect from 'effect/Effect';
import * as Schema from 'effect/Schema';
import { vi } from 'vitest';

import { reservationV1 } from '../declarations/models/reservationV1.ts';

import { employeeV1 } from './employeeV1.ts';
import { employee, preferencesV2 } from './preferencesV2.ts';

export const authenticate = vi.fn(() => Effect.die('replay authenticated'));
export const authorize = vi.fn(() => Effect.void);
export const employeeV2 = upgradeActor({
  from: employeeV1,
  authentication: {
    identity: employee,
    credentialsSchema: Schema.String,
    claimsSchema: Schema.Struct({
      team: Schema.String,
      name: Schema.String,
    }).check(
      Schema.makeFilter(({ name }) => name.length > 0),
      Schema.makeFilter(({ team }) => team.length > 0),
    ),
    authenticate,
  },
  authorize,
  up: {
    identity: ({ userId }) => ({
      employeeId: userId,
      organizationId: Unrecorded,
    }),
    claims: ({ department }) => ({ team: department, name: Unrecorded }),
  },
  down: {
    identity: ({ employeeId }) => ({ userId: employeeId }),
    claims: ({ team }) => ({ department: team }),
  },
  selections: {
    reservation: employeeV1.db.findMany(reservationV1, {
      where: { id: { eq: sql.placeholder('organizationId') } },
    }),
  },
  contracts: { preferences: preferencesV2 },
  guards: {
    preferences: ({ claims, payload }) =>
      Effect.gen(function* () {
        if (claims.team !== 'billing' || (payload.showName && !claims.name)) {
          return yield* Effect.die('wrong employee');
        }
      }),
  },
});
