import * as Schema from 'effect/Schema';
import { expect, it } from 'vitest';

import { makeAggregateAgentRelease } from '../src/agent/makeAggregateAgentRelease.ts';
import { defineAggregate } from '../src/aggregate/defineAggregate.ts';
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
