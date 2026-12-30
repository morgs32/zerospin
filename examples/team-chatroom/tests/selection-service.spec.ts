import { describe, expect, it } from '@effect/vitest';
import { makeAggregateSpec } from '@zerospin/core/declaration/makeReleaseSpecs';
import { getReleaseDependencies } from '@zerospin/core/system/getReleaseDependencies';
import * as sdk from '@zerospin/sdk';
import * as server from '@zerospin/sdk/server';

import { profileSpec } from './selectionFixtures.ts';

const users = sdk.defineService({ name: 'users' });
const team = sdk.defineAggregate({ name: 'team' });
const source = sdk.makeLimitedModel({
  definition: { name: 'profile', abbreviation: 'pro' },
  version: 1,
  attributes: { username: sdk.primitives.text({ unique: true }) },
  indexes: [],
});
const db = sdk.makeQueryDbVersion({ models: { profile: source } });
const memberProfilePublisherV3 = server.makeActor({
  definition: server.defineServiceActor({ name: 'memberProfilePublisher' }),
  version: 3,
  db,
  exposedModels: db.models,
  selections: { profile: db.findMany(source) },
});
const first = server.makeAggregate({
  definition: team,
  version: 1,
  actors: {},
  subscriptions: {
    members: { service: users, version: 2, actor: memberProfilePublisherV3 },
  },
});

describe('Service selection subscriptions', () => {
  it('pins the Aggregate grant as a dependency of the source Service', () => {
    expect(
      getReleaseDependencies(profileSpec, {
        serviceName: 'users',
        serviceVersion: 1,
      }),
    ).toEqual([
      {
        caller: 'memberProfilePublisher.members',
        binding: 'command',
        release: { aggregateName: 'organization', aggregateVersion: 1 },
        contractName: 'importSelection_members',
        contractVersion: 1,
      },
    ]);
  });

  it('keeps the bound Service selection read-only through Aggregate upgrades', () => {
    const { profile } = sdk.serviceSelectionModels(
      'members',
      memberProfilePublisherV3.exposedModels,
    );
    const next = server.upgradeAggregate({ branchFrom: first, version: 2 });
    expect(makeAggregateSpec(first).contracts).toEqual({
      importSelection_members: 1,
    });
    expect(makeAggregateSpec(next).contracts).toEqual({
      importSelection_members: 1,
    });
    expect(next.subscriptions.members.profile).toBe(profile);
    expect(profile.attributes).toEqual({ username: sdk.primitives.text() });
    expect(() => profile.operations).toThrow(
      'Subscribed model members_profile is read-only',
    );
    expect(makeAggregateSpec(next).subscriptions).toEqual({
      members: {
        serviceName: 'users',
        serviceVersion: 2,
        actorName: 'memberProfilePublisher',
        actorVersion: 3,
      },
    });
    const rebuilt = server.upgradeAggregate({
      rebuildFrom: next,
      version: 3,
      subscriptions: { members: null },
    });
    expect(makeAggregateSpec(rebuilt).subscriptions).toBeUndefined();
    expect(rebuilt.models).toEqual({});
    expect(rebuilt.contracts).toEqual({});
    expect(rebuilt.actors).toEqual({});
  });

  it('refuses a caller-selected Aggregate ID and using a subscribed model as a source', () => {
    const forged = {
      service: users,
      version: 2,
      actor: memberProfilePublisherV3,
      aggregateId: 'beacon',
    };
    expect(() =>
      server.makeAggregate({
        definition: team,
        version: 1,
        actors: {},
        subscriptions: { members: forged },
      }),
    ).toThrow('aggregateId');
    const { profile } = first.subscriptions.members;
    expect(() =>
      sdk.serviceSelectionModels('copy', { members_profile: profile }),
    ).toThrow('Expected a canonical exposed model');
  });

  it('rejects writes through a different model naming the subscribed table', () => {
    const forged = sdk.makeModel({
      definition: { name: 'members_profile', abbreviation: 'pro' },
      version: 1,
      attributes: { username: sdk.primitives.text() },
      indexes: [],
    });
    const write = sdk.makeContract({
      definition: sdk.defineAggregateContract('write'),
      version: 1,
      payload: {},
      operations: { create: forged.operations.create },
    });
    expect(() =>
      server.makeAggregate({
        definition: team,
        version: 1,
        actors: {},
        subscriptions: {
          members: {
            service: users,
            version: 2,
            actor: memberProfilePublisherV3,
          },
        },
        contracts: { write },
      }),
    ).toThrow('Subscribed model members_profile is read-only');
  });
});
