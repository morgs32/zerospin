import * as Effect from 'effect/Effect';
import * as Schema from 'effect/Schema';
import { describe, expect, it } from 'vitest';

import { makeActor } from '../src/actor/makeActor.ts';
import { defineAggregate } from '../src/aggregate/defineAggregate.ts';
import { makeAggregate } from '../src/aggregate/make/makeAggregate.ts';
import { defineAggregateContract } from '../src/contracts/defineAggregateContract.ts';
import { makeContract } from '../src/contracts/make/makeContract.ts';
import { makeAggregateContractExtension } from '../src/contracts/makeAggregateContractExtension.ts';
import { ReleaseSpecSchema } from '../src/declaration/ReleaseSpecSchemas.ts';
import { defineModel } from '../src/models/defineModel.ts';
import { makeModel } from '../src/models/make/makeModel.ts';
import { makeQueryDbVersion } from '../src/models/make/makeQueryDbVersion.ts';
import { makeServicePublisherSubscriptionContracts } from '../src/models/makeSubscriptionContracts.ts';
import { defineService } from '../src/service/defineService.ts';
import { defineServiceActor } from '../src/serviceActor/defineServiceActor.ts';
import { makeSystem } from '../src/system/make/makeSystem/makeSystem.ts';
import { makeSystemSpec } from '../src/system/make/makeSystemSpec.ts';
import { SystemSpecBodySchema } from '../src/system/SystemSpecSchema.ts';

const resource = defineModel({ name: 'order', abbreviation: 'ord' });
const order = makeModel({
  definition: resource,
  version: 1,
  attributes: {},
  indexes: [],
});
const expire = makeContract({
  definition: defineAggregateContract('expire'),
  version: 1,
  payload: {},
  operations: { create: order.operations.create },
  program: ({ operations }) =>
    operations.create({ resourceId: 'ord_one', attributes: {} }),
});
const user = makeAggregate({
  definition: defineAggregate({ name: 'user' }),
  version: 1,
  actors: {},
  models: { order },
  contracts: { expire },
});
const releases = { 1: user };
const aggregates = { user: { releases } };
const shop = { name: 'shop', aggregates };
const collision =
  'The authored name user identifies both an Aggregate and a Service';

describe('authored names', () => {
  it.each(['Purchase', 'purchase_history', '', '-edge', 'edge-', 'release--1'])(
    'rejects invalid System name %j',
    name => {
      expect(() => makeSystem({ name, aggregates: {} })).toThrow(
        `Expected a lowercase kebab-case name, got ${JSON.stringify(name)}`,
      );
    },
  );

  const name = 'purchase-history';
  const invalid = 'Expected a lowercase kebab-case name, got "Purchase"';
  it('checks Aggregate names', () => {
    expect(defineAggregate({ name }).name).toBe(name);
    expect(() => defineAggregate({ name: 'Purchase' })).toThrow(invalid);
  });
  it('checks Service names', () => {
    expect(defineService({ name }).name).toBe(name);
    expect(() => defineService({ name: 'Purchase' })).toThrow(invalid);
  });
  it.each([
    { systemName: 'Bad-Name' },
    { aggregates: { 'Bad-Name': {} } },
    { services: { 'Bad-Name': {} } },
  ])('checks registry names even with empty metadata %j', changed => {
    const spec = {
      systemName: 'shop',
      aggregates: {},
      services: {},
    };
    expect(() =>
      Schema.decodeUnknownSync(SystemSpecBodySchema)({ ...spec, ...changed }),
    ).toThrow('Bad-Name');
  });

  it('rejects a literal name collision during compilation and composition', () => {
    const services = { user: { releases: {} } };
    // @ts-expect-error An authored name can belong to only one family.
    expect(() => makeSystem({ ...shop, services })).toThrow(collision);
  });
  it('rejects the same collision through a computed name', () => {
    const name: string = user.name;
    const services = { [name]: { releases: {} } };
    expect(() => makeSystem({ ...shop, services })).toThrow(collision);
  });
  it('permits distinct names in a kebab-case System', () => {
    const system = makeSystem({
      name,
      aggregates,
      services: { stock: { releases: {} } },
    });
    expect(system.aggregates.user.releases[1]).toBe(user);
  });
});

describe('reserved subscription names', () => {
  const models = { order };
  const db = makeQueryDbVersion({ models });
  const subscriptions = makeServicePublisherSubscriptionContracts('orders', {
    service: defineService({ name: 'publisher' }),
    version: 1,
    actor: makeActor({
      definition: defineServiceActor({ name: 'orders' }),
      version: 1,
      db,
      exposedModels: models,
      selections: { order: db.findMany(order) },
      subscribable: true,
    }),
  });
  it.each([
    'startSubscription',
    'applySubscriptionDelta',
    'endSubscription',
  ] as const)(
    'rejects %s as an authored command in both declaration formats',
    commandName => {
      const contract = subscriptions[commandName];
      expect(() =>
        makeAggregate({
          definition: user.definition,
          version: 1,
          actors: {},
          models: { order },
          contracts: { [commandName]: contract },
        }),
      ).toThrow(`Reserved trusted command name ${commandName}`);
      expect(() =>
        makeAggregateContractExtension(contract, {
          models: {},
          operations: {},
          program: () => Effect.void,
        }),
      ).toThrow(
        'A contract extension requires an exact ordinary Aggregate contract',
      );

      const spec = makeSystemSpec({ system: makeSystem(shop) });
      const owner = spec.aggregates.user!;
      const authored = owner.contractVersions.expire![1]!;
      const release = owner.releases[1]!;
      const candidate = {
        ...spec,
        aggregates: {
          user: {
            ...owner,
            releases: {
              1: {
                ...release,
                contracts: { [commandName]: 1 },
                trustedContracts: {},
              },
            },
            contractVersions: {
              [commandName]: { 1: { ...authored, commandName } },
            },
          },
        },
      };
      expect(() =>
        Schema.decodeUnknownSync(SystemSpecBodySchema)(candidate),
      ).toThrow(`Subscription reserves command ${commandName}`);
      const portableOwner = candidate.aggregates.user;
      expect(() =>
        Schema.decodeUnknownSync(ReleaseSpecSchema)({
          aggregate: portableOwner.releases[1],
          actors: {},
          models: portableOwner.modelVersions,
          contracts: portableOwner.contractVersions,
        }),
      ).toThrow(`Subscription reserves command ${commandName}`);
      expect(() =>
        Schema.decodeUnknownSync(ReleaseSpecSchema)({
          aggregate: {
            ...release,
            extensions: {
              [commandName]: {
                sourceVersion: 1,
                models: {},
                operations: [],
                commandOperations: {},
              },
            },
          },
          actors: {},
          models: owner.modelVersions,
          contracts: owner.contractVersions,
        }),
      ).toThrow(`Subscription reserves command ${commandName}`);
    },
  );
});
