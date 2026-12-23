import { Effect, Schema } from 'effect';
import { expect, it } from 'vitest';

import { makeAggregateRelease } from '../src/aggregate/make/makeAggregateRelease.ts';
import { makeServiceRelease } from '../src/service/make/makeServiceRelease.ts';
import { makeSystem } from '../src/system/make/makeSystem/makeSystem.ts';

const account = { name: 'account' } as const;
const read = { input: Schema.String, execute: () => Effect.succeed('one') };
const api = { read };
const aggregate = makeAggregateRelease(account, {
  version: 1,
  actors: {},
  api,
});
const service = makeServiceRelease(account, { version: 1, models: {}, api });

it('binds reads only on the declaring Aggregate release', () => {
  expect(aggregate.api.read.execute).toBe(read.execute);
  expect(
    makeAggregateRelease(account, {
      version: 2,
      actors: {},
      branchFrom: aggregate,
    }).api,
  ).toEqual({});
});

it('binds reads only on the declaring Service release', () => {
  expect(service.api.read.execute).toBe(read.execute);
  expect(
    makeServiceRelease(account, { version: 2, models: {}, branchFrom: service })
      .api,
  ).toEqual({});
});

it.each(['then', 'toString'])('refuses reserved API member %s', name => {
  const api = { [name]: read };
  expect(() =>
    makeServiceRelease(account, { version: 1, models: {}, api }),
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
  const caller = makeServiceRelease(
    { name: 'audit' },
    { version: 1, models: {}, aggregateApiGrants: [grant] },
  );
  const aggregates = { account: { releases: { 1: aggregate } } };
  const services = { audit: { releases: { 1: caller } } };
  expect(() => makeSystem({ name: 'shop', aggregates, services })).toThrow(
    `audit@1 requires undeclared Aggregate API method ${grant.aggregateName}@${grant.aggregateVersion}.${grant.methods.at(-1)}`,
  );
});
