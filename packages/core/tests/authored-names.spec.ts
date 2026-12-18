import * as Schema from 'effect/Schema';
import { expect, it } from 'vitest';

import { makeAggregateAgentRelease } from '../src/agent/makeAggregateAgentRelease.ts';
import { defineAggregate } from '../src/aggregate/defineAggregate.ts';
import { makeAggregateRelease } from '../src/aggregate/make/makeAggregateRelease.ts';
import { makeQueryDbVersion } from '../src/models/make/makeQueryDbVersion.ts';
import { defineService } from '../src/service/defineService.ts';
import { makeSystem } from '../src/system/make/makeSystem/makeSystem.ts';
import { SystemSpecBodySchema } from '../src/system/SystemSpecSchema.ts';

it('requires lowercase kebab-case when declaring a System, Aggregate, Service or Agent', () => {
  const declarations = [
    (name: string) => makeSystem({ name, aggregates: {} }),
    (name: string) => defineAggregate({ name }),
    (name: string) => defineService({ name }),
    (agentName: string) =>
      makeAggregateAgentRelease({
        aggregateName: 'user',
        aggregateVersion: 1,
        agentName,
        agentVersion: 1,
        db: makeQueryDbVersion({ models: {} }),
        selections: {},
        contracts: {},
      }),
  ];
  for (const declare of declarations) {
    expect(() => declare('purchase-history')).not.toThrow();
    for (const invalid of [
      'Purchase',
      'purchase_history',
      '',
      '-edge',
      'edge-',
      'release--1',
    ]) {
      expect(() => declare(invalid)).toThrow(JSON.stringify(invalid));
    }
  }
});

it('requires the Agent key to match its declaration on the registered Aggregate', () => {
  const user = makeAggregateRelease(defineAggregate({ name: 'user' }), {
    version: 1,
    actors: {},
  });
  const purchases = makeAggregateAgentRelease({
    aggregateName: 'user',
    aggregateVersion: 1,
    agentName: 'purchases',
    agentVersion: 2,
    db: makeQueryDbVersion({ models: {} }),
    selections: {},
    contracts: {},
  });
  expect(() =>
    makeSystem({
      name: 'shop',
      aggregates: {
        user: {
          releases: { 1: user },
          // @ts-expect-error The registered name must be purchases.
          agents: { orders: purchases },
        },
      },
    }),
  ).toThrow('Aggregate Agent must bind its exact registered owner release');
});

it('rejects malformed registry names in portable metadata, including empty registries', () => {
  const spec = {
    systemName: 'shopping',
    aggregates: {},
    services: {},
    aggregateAgents: {},
    serviceAgents: {},
  };
  const decode = Schema.decodeUnknownSync(SystemSpecBodySchema);
  expect(() => decode({ ...spec, systemName: 'Shopping' })).toThrow('Shopping');
  expect(() =>
    decode({ ...spec, aggregateAgents: { 'Bad-Owner': {} } }),
  ).toThrow('Bad-Owner');
});

it('requires distinct Aggregate and Service registry keys, including computed keys', () => {
  const inventory = makeAggregateRelease(
    defineAggregate({ name: 'inventory' }),
    {
      version: 1,
      actors: {},
    },
  );
  const aggregates = { inventory: { releases: { 1: inventory } } };
  const services = { inventory: { releases: {} } };
  expect(() =>
    makeSystem({
      name: 'shop',
      aggregates,
      // @ts-expect-error An authored name can belong to only one family.
      services,
    }),
  ).toThrow(/inventory.*Aggregate.*Service/);
  const dynamicName: string = inventory.name;
  expect(() =>
    makeSystem({
      name: 'shop',
      aggregates,
      services: { [dynamicName]: services.inventory },
    }),
  ).toThrow(/inventory.*Aggregate.*Service/);
  expect(
    makeSystem({
      name: 'shop',
      aggregates,
      services: { stock: { releases: {} } },
    }).aggregates.inventory.releases[1],
  ).toBe(inventory);
});
