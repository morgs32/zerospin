import { Effect, Schema } from 'effect';
import { expect, it } from 'vitest';

import {
  makeAggregate,
  upgradeAggregate,
} from '../src/aggregate/make/makeAggregate.ts';
import {
  makeService,
  upgradeService,
} from '../src/service/make/makeService.ts';
import { makeSystem } from '../src/system/make/makeSystem/makeSystem.ts';

const account = { name: 'account' } as const;
const read = { input: Schema.String, execute: () => Effect.succeed('one') };
const api = { read };
const aggregate = makeAggregate({
  definition: account,
  version: 1,
  actors: {},
  api,
});
const service = makeService({
  definition: { name: 'accounts' },
  version: 1,
  models: {},
  api,
});

it('removes explicitly withdrawn reads from the next Aggregate release', () => {
  expect(aggregate.api.read.execute).toBe(read.execute);
  expect(
    upgradeAggregate({
      version: 2,
      api: { read: null },
      branchFrom: aggregate,
    }).api,
  ).toEqual({});
});

it('removes explicitly withdrawn reads from the next Service release', () => {
  expect(service.api.read.execute).toBe(read.execute);
  expect(
    upgradeService({ version: 2, api: { read: null }, branchFrom: service })
      .api,
  ).toEqual({});
});

it.each(['then', 'toString'])('refuses reserved API member %s', name => {
  const api = { [name]: read };
  expect(() =>
    makeService({ definition: account, version: 1, models: {}, api }),
  ).toThrow(`Expected no excess property\n  at ["api"]["${name}"]`);
});

it.each([
  { aggregateName: 'other' },
  { aggregateVersion: 2 },
  { methods: ['read', 'toString'] as const },
])('refuses an unbound Aggregate API grant %j', changed => {
  const grant = {
    aggregateName: 'account',
    aggregateVersion: 1,
    methods: ['read'] as const,
    ...changed,
  };
  const caller = makeService({
    definition: { name: 'audit' },
    version: 1,
    models: {},
    aggregateApiGrants: [grant],
  });
  const aggregates = { account: { releases: { 1: aggregate } } };
  const services = { audit: { releases: { 1: caller } } };
  expect(() => makeSystem({ name: 'shop', aggregates, services })).toThrow(
    `audit@1 requires undeclared Aggregate API method ${grant.aggregateName}@${grant.aggregateVersion}.${grant.methods.at(-1)}`,
  );
});

it.each([
  { owner: 'Aggregate', upgrade: upgradeAggregate, from: aggregate },
  { owner: 'Service', upgrade: upgradeService, from: service },
])(
  'requires exactly one predecessor for a $owner upgrade',
  ({ upgrade, from }) => {
    const refusal =
      'An upgrade requires exactly one of branchFrom or rebuildFrom';
    expect(() => Reflect.apply(upgrade, undefined, [{ version: 2 }])).toThrow(
      refusal,
    );
    expect(() =>
      Reflect.apply(upgrade, undefined, [
        { version: 2, branchFrom: from, rebuildFrom: from },
      ]),
    ).toThrow(refusal);
  },
);

it('carries forward reads through both initialization modes in a System', () => {
  const branched = upgradeAggregate({ branchFrom: aggregate, version: 2 });
  const rebuilt = upgradeService({ rebuildFrom: service, version: 2 });
  const system = makeSystem({
    name: 'shop',
    aggregates: { account: { releases: { 1: aggregate, 2: branched } } },
    services: { accounts: { releases: { 1: service, 2: rebuilt } } },
  });
  expect(system.aggregates.account.releases[2].branchFrom).toBe(aggregate);
  expect(system.services.accounts.releases[2].rebuildFrom).toBe(service);
  expect(branched.api.read.execute).toBe(read.execute);
  expect(rebuilt.api.read.execute).toBe(read.execute);
});
