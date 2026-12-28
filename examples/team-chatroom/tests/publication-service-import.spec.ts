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
const publication = {
  service: users,
  serviceVersion: 2,
  actorName: 'memberProfiles',
  actorVersion: 3,
  namespace: 'members',
  model: source,
};

describe('Service selection imports', () => {
  it('pins the Aggregate grant as a dependency of the publishing Service', () => {
    expect(
      getReleaseDependencies(profileSpec, {
        serviceName: 'users',
        serviceVersion: 1,
      }),
    ).toEqual([
      {
        caller: 'memberProfiles.members',
        binding: 'command',
        release: { aggregateName: 'organization', aggregateVersion: 1 },
        contractName: 'importSelection_members',
        contractVersion: 1,
      },
    ]);
  });

  it('keeps the bound Service selection read-only through Aggregate upgrades', () => {
    const profile = sdk.importServiceSelection(publication);
    const first = server.makeAggregate({
      definition: team,
      version: 1,
      imports: { profile },
      actors: {},
    });
    const next = server.upgradeAggregate({ branchFrom: first, version: 2 });
    expect(makeAggregateSpec(first).contracts).toEqual({
      importSelection_members: 1,
    });
    expect(makeAggregateSpec(next).contracts).toEqual({
      importSelection_members: 1,
    });
    expect(next.models.profile).toBe(profile);
    expect(profile.attributes).toEqual({ username: sdk.primitives.text() });
    expect(() => profile.operations).toThrow(
      'Imported selection profile is read-only',
    );
    expect(makeAggregateSpec(next).imports).toEqual({
      profile: {
        serviceName: 'users',
        serviceVersion: 2,
        actorName: 'memberProfiles',
        actorVersion: 3,
        namespace: 'members',
      },
    });
    const rebuilt = server.upgradeAggregate({
      rebuildFrom: next,
      version: 3,
      imports: { profile: null },
    });
    expect(makeAggregateSpec(rebuilt).imports).toBeUndefined();
    expect(rebuilt.models).toEqual({});
    expect(rebuilt.contracts).toEqual({});
    expect(rebuilt.actors).toEqual({});
  });

  it('refuses a caller-selected Aggregate ID and a republished import', () => {
    const forged = { ...publication, aggregateId: 'beacon' };
    expect(() => sdk.importServiceSelection(forged)).toThrow('aggregateId');
    const profile = sdk.importServiceSelection(publication);
    expect(() =>
      sdk.importServiceSelection({ ...publication, model: profile }),
    ).toThrow('An imported selection cannot itself be published');
  });

  it('rejects authored writes through a source model with the same name', () => {
    const profile = sdk.importServiceSelection(publication);
    const write = sdk.makeContract({
      definition: sdk.defineAggregateContract('write'),
      version: 1,
      payload: {},
      operations: { create: source.operations.create },
    });
    expect(() =>
      server.makeAggregate({
        definition: team,
        version: 1,
        imports: { profile },
        actors: {},
        contracts: { write },
      }),
    ).toThrow('Imported selection profile is read-only');
  });
});
