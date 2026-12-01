import * as Effect from 'effect/Effect';
import * as Schema from 'effect/Schema';
import { expect, it } from 'vitest';

import { makeAggregateRelease } from '../src/aggregate/make/makeAggregateRelease.ts';
import { makeServiceRelease } from '../src/service/make/makeServiceRelease.ts';

it('binds declared read methods to the exact Aggregate or Service release', () => {
  const read = { input: Schema.String, execute: () => Effect.succeed('one') };
  const account = { name: 'account' };
  const service = makeServiceRelease(account, {
    version: 1,
    models: {},
    api: { read },
  });
  const aggregate = makeAggregateRelease(account, {
    version: 1,
    actors: {},
    api: { read },
  });
  expect(service.api.read.execute).toBe(read.execute);
  expect(aggregate.api.read.execute).toBe(read.execute);
  expect(
    makeServiceRelease(account, { version: 2, models: {}, branchFrom: service })
      .api,
  ).toEqual({});
});

it('rejects a read method that would make the API handle thenable', () => {
  expect(() =>
    makeServiceRelease(
      { name: 'account' },
      {
        version: 1,
        models: {},
        api: { then: { input: Schema.String, execute: () => Effect.void } },
      },
    ),
  ).toThrow();
});
