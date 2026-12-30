import { describe, expect, it } from '@effect/vitest';
import { makeAggregateSpec } from '@zerospin/core/declaration/makeReleaseSpecs';
import { makeResourceDbConfig } from '@zerospin/core/drizzle/make/makeDbConfig/makeDbConfig';
import { readEnrolledSelection } from '@zerospin/core/models/reads/readActorSelection';
import { getReleaseDependencies } from '@zerospin/core/system/getReleaseDependencies';
import { openHarnessDb } from '@zerospin/core/testing/systemHarness/openHarnessDb';
import * as sdk from '@zerospin/sdk';
import * as server from '@zerospin/sdk/server';
import * as Effect from 'effect/Effect';
import * as Exit from 'effect/Exit';

import { memberProfilePublisherV1 } from './selection/memberProfilePublisherV1.ts';
import { memberProfilePublisherV2 } from './selection/memberProfilePublisherV2.ts';
import { organization } from './selection/organizationV1.ts';
import { users } from './selection/profileServiceV1.ts';
import { profileSpec } from './selectionFixtures.ts';

const team = sdk.defineAggregate({ name: 'team' });

describe('Service selection subscriptions', () => {
  it('inherits the Service publisher opt-in on upgrade', () => {
    const next = server.upgradeActor({ from: memberProfilePublisherV1 });
    expect(next.subscribable).toBe(true);
  });

  it('refuses a read-only Service Actor without opt-in', () => {
    expect(() =>
      server.makeAggregate({
        definition: team,
        version: 1,
        actors: {},
        subscriptions: {
          members: {
            service: users,
            version: 2,
            // @ts-expect-error A Service Actor must opt in before an Aggregate can subscribe.
            actor: memberProfilePublisherV2,
          },
        },
      }),
    ).toThrow(
      'Subscription members requires subscribable: true on memberProfilePublisher@2',
    );
  });

  it.effect('refuses a retained selection on the unpublished version', () =>
    Effect.gen(function* () {
      const { models } = memberProfilePublisherV2.db;
      const release = server.makeService({
        definition: users,
        version: 2,
        models,
        actors: { memberProfilePublisher: memberProfilePublisherV2 },
      });
      const refusal = yield* Effect.exit(
        readEnrolledSelection({
          db: yield* openHarnessDb(makeResourceDbConfig({ models })),
          release,
          selection: {
            aggregateId: 'red',
            actorName: 'memberProfilePublisher',
            actorVersion: 2,
          },
        }),
      );
      expect(Exit.findErrorOption(refusal)).toMatchObject({
        value: { code: 'selection-binding-mismatch' },
      });
    }),
  );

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

  it('opts in on Service Actor upgrade and keeps the selection read-only through Aggregate upgrades', () => {
    const memberProfilePublisherV3 = server.upgradeActor({
      from: memberProfilePublisherV2,
      subscribable: true,
    });
    expect(memberProfilePublisherV3.subscribable).toBe(true);
    const first = server.makeAggregate({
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
    });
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
      version: 1,
      actor: memberProfilePublisherV1,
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
    const { profile } = organization.subscriptions.members;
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
            version: 1,
            actor: memberProfilePublisherV1,
          },
        },
        contracts: { write },
      }),
    ).toThrow('Subscribed model members_profile is read-only');
  });
});
