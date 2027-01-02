import { expect, it } from '@effect/vitest';
import { primitives } from '@zerospin/shapes';
import * as Effect from 'effect/Effect';
import * as Schema from 'effect/Schema';
import { expectTypeOf } from 'vitest';

import { defineAggregate } from '../src/aggregate/defineAggregate.ts';
import {
  makeAggregate,
  upgradeAggregate,
} from '../src/aggregate/make/makeAggregate.ts';
import { defineAggregateContract } from '../src/contracts/defineAggregateContract.ts';
import { makeContract } from '../src/contracts/make/makeContract.ts';
import { defineModel } from '../src/models/defineModel.ts';
import { makeModel } from '../src/models/make/makeModel.ts';
import { defineService } from '../src/service/defineService.ts';
import { makeService } from '../src/service/make/makeService.ts';
import {
  makeSystem,
  retired,
} from '../src/system/make/makeSystem/makeSystem.ts';
import { makeSystemSpec } from '../src/system/make/makeSystemSpec.ts';
import { SystemSpecSchema } from '../src/system/SystemSpecSchema.ts';

it('projects retirement for exact registrations while preserving release and predecessor identity', () => {
  const teamV1 = makeAggregate({
    definition: defineAggregate({ name: 'team' }),
    version: 1,
    models: {},
    actors: {},
  });
  const teamV2 = upgradeAggregate({ branchFrom: teamV1, version: 2 });
  const usersV1 = makeService({
    definition: defineService({ name: 'users' }),
    version: 1,
    models: {},
  });
  const system = makeSystem({
    name: 'retirement',
    aggregates: { team: { releases: { 1: retired(teamV1), 2: teamV2 } } },
    services: { users: { releases: { 1: retired(usersV1) } } },
  });
  expectTypeOf(system.aggregates.team.releases[1]).toEqualTypeOf(teamV1);
  expect(system.aggregates.team.releases[1]).toBe(teamV1);
  expect(system.aggregates.team.releases[2].branchFrom).toBe(teamV1);
  expectTypeOf(system.services.users.releases[1]).toEqualTypeOf(usersV1);
  expect(system.services.users.releases[1]).toBe(usersV1);

  const spec = Schema.decodeUnknownSync(SystemSpecSchema)(
    JSON.parse(JSON.stringify(makeSystemSpec({ system }))),
  );
  expect(spec.aggregates.team?.releases[1]?.retired).toBe(true);
  expect(spec.aggregates.team?.releases[2]?.retired).toBeUndefined();
  expect(spec.services.users?.releases[1]?.retired).toBe(true);

  const active = makeSystem({
    name: 'retirement',
    aggregates: { team: { releases: { 1: teamV1, 2: teamV2 } } },
    services: { users: { releases: { 1: usersV1 } } },
  });
  const activeSpec = makeSystemSpec({ system: active });
  expect(activeSpec.aggregates.team?.releases[1]?.retired).toBeUndefined();
  expect(activeSpec.services.users?.releases[1]?.retired).toBeUndefined();
  expect(activeSpec.hash).not.toBe(spec.hash);
});

it('keeps historical schedule contracts without designating a dispatcher', () => {
  const reservation = makeModel({
    definition: defineModel({ name: 'reservation', abbreviation: 'rsv' }),
    version: 1,
    attributes: { expiresAt: primitives.integer() },
    indexes: [],
  });
  const expire = makeContract({
    definition: defineAggregateContract('expire'),
    version: 1,
    payload: { resourceId: primitives.id({ abbreviation: 'rsv' }) },
    operations: { expire: reservation.operations.delete },
    program: ({ operations, payload }) =>
      operations.expire({ resourceId: payload.resourceId }),
  });
  const account = makeAggregate({
    definition: defineAggregate({ name: 'account' }),
    version: 1,
    models: { reservation },
    actors: {},
    scheduledContracts: { expire },
    onEvaluatedCommand: () => Effect.void,
  });
  const system = makeSystem({
    name: 'retirement',
    aggregates: { account: { releases: { 1: retired(account) } } },
  });
  const spec = Schema.decodeUnknownSync(SystemSpecSchema)(
    makeSystemSpec({ system }),
  );
  expect(spec.aggregates.account?.scheduleDispatcher).toBeUndefined();
  expect(spec.aggregates.account?.releases[1]?.scheduledContracts).toEqual({
    expire: 1,
  });
  expect(() =>
    makeSystem({
      name: 'retirement',
      aggregates: { account: { releases: { 1: account } } },
    }),
  ).toThrow(
    'Schedule dispatcher must select a release with scheduled contracts',
  );
});
