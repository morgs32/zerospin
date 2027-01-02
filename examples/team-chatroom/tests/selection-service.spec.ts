import { describe, expect, it } from '@effect/vitest';
import { makeAggregateSessionDefinition } from '@zerospin/browser';
import { makeAggregateSessionLock } from '@zerospin/core/aggregateSession/make/makeAggregateSessionLock';
import { makeAggregateSpec } from '@zerospin/core/declaration/makeReleaseSpecs';
import { makeResourceDbConfig } from '@zerospin/core/drizzle/make/makeDbConfig/makeDbConfig';
import { readEnrolledSelection } from '@zerospin/core/models/reads/readActorSelection';
import { getReleaseDependencies } from '@zerospin/core/system/getReleaseDependencies';
import { openHarnessDb } from '@zerospin/core/testing/systemHarness/openHarnessDb';
import * as sdk from '@zerospin/sdk';
import * as server from '@zerospin/sdk/server';
import { validateAggregateSessionLock } from '@zerospin/system-worker/AggregateVersionRepo/authorizeAggregateSession/validateAggregateSessionLock';
import * as Effect from 'effect/Effect';
import * as Exit from 'effect/Exit';

import { exposed as profile } from './selection/exposedProfileV1.ts';
import { memberProfilePublisherV1 } from './selection/memberProfilePublisherV1.ts';
import { memberProfilePublisherV2 } from './selection/memberProfilePublisherV2.ts';
import { organizationSession } from './selection/organizationSession.ts';
import { organization } from './selection/organizationV1.ts';
import { users } from './selection/profileServiceV1.ts';
import {
  profile as fullProfile,
  definition as profileDefinition,
} from './selection/profileV1.ts';
import { uniqueProfileV1 } from './selection/uniqueProfileV1.ts';
import { profileSpec, type profileSystem } from './selectionFixtures.ts';

const team = sdk.defineAggregate({ name: 'team' });

describe('Service selection subscriptions', () => {
  it.effect(
    'keeps the Users profile read-only in the Organization Session lock',
    () =>
      Effect.gen(function* () {
        expect(organizationSession.models.profile).toBe(profile);
        const lock = makeAggregateSessionLock(organizationSession);
        const { serviceModels, ...unqualified } = lock;
        expect(serviceModels).toEqual(['profile']);
        const accepted = yield* validateAggregateSessionLock({
          aggregateRelease: organization,
          sessionName: lock.sessionName,
          aggregateSessionLock: lock,
        });
        expect(accepted.models.profile).toBe(profile);
        const substituted = makeAggregateSessionLock({
          ...organizationSession,
          models: { ...organizationSession.models, profile: fullProfile },
          serviceModels: { profile: fullProfile },
        });
        const wrongModel = yield* Effect.exit(
          validateAggregateSessionLock({
            aggregateRelease: organization,
            sessionName: lock.sessionName,
            aggregateSessionLock: substituted,
          }),
        );
        expect(Exit.findErrorOption(wrongModel)).toMatchObject({
          value: {
            code: 'aggregate-session-lock-unsupported',
            extra: { definitionPath: 'lock.models.profile.projectedShape' },
          },
        });
        const refused = yield* Effect.exit(
          validateAggregateSessionLock({
            aggregateRelease: organization,
            sessionName: lock.sessionName,
            aggregateSessionLock: unqualified,
          }),
        );
        expect(Exit.findErrorOption(refused)).toMatchObject({
          value: {
            code: 'aggregate-session-lock-unsupported',
            extra: { definitionPath: 'lock.serviceModels' },
          },
        });
      }),
  );

  it('refuses a malformed Service model map before binding the Session', () => {
    expect(() =>
      // @ts-expect-error The browser must supply a keyed map of source models.
      makeAggregateSessionDefinition<typeof profileSystem>()({
        identity: organizationSession.identity,
        systemName: 'chatroom',
        aggregateName: 'organization',
        aggregateVersion: 1,
        actorName: 'member',
        actorVersion: 1,
        sessionName: 'organization',
        models: {},
        serviceModels: false,
        contracts: {},
      }),
    ).toThrow('serviceModels');
  });

  it('rejects a Session write through the full Users profile declaration', () => {
    const remove = sdk.makeContract({
      definition: sdk.defineAggregateContract('remove'),
      version: 1,
      payload: { profileId: sdk.modelId({ model: profileDefinition }) },
      operations: { erase: fullProfile.operations.delete },
      program: ({ payload, operations }) =>
        operations.erase({ resourceId: payload.profileId }),
    });
    expect(() =>
      makeAggregateSessionDefinition<typeof profileSystem>()({
        identity: organizationSession.identity,
        systemName: 'chatroom',
        aggregateName: 'organization',
        aggregateVersion: 1,
        actorName: 'member',
        actorVersion: 1,
        sessionName: 'organization',
        models: {},
        serviceModels: { profile },
        // @ts-expect-error A Session cannot write a selected profile.
        contracts: { remove },
      }),
    ).toThrow('Subscribed model profile is read-only');
  });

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
          memberProfilePublisher: {
            service: users,
            version: 2,
            // @ts-expect-error A Service Actor must opt in before an Aggregate can subscribe.
            actor: memberProfilePublisherV2,
          },
        },
      }),
    ).toThrow(
      'Subscription memberProfilePublisher requires subscribable: true on memberProfilePublisher@2',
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
            aggregateName: 'organization',
            serviceName: 'users',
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

  it('pins the exact Service publisher as a dependency of the Aggregate consumer', () => {
    expect(
      getReleaseDependencies(profileSpec, {
        aggregateName: 'organization',
        aggregateVersion: 1,
      }),
    ).toEqual([
      {
        caller: 'memberProfilePublisher',
        binding: 'subscription',
        release: { serviceName: 'users', serviceVersion: 1 },
      },
    ]);
    expect(
      getReleaseDependencies(profileSpec, {
        serviceName: 'users',
        serviceVersion: 1,
      }),
    ).toEqual([]);
  });

  it('opts in on Service Actor upgrade and preserves the exposed declaration through Aggregate upgrades', () => {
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
        memberProfilePublisher: {
          service: users,
          version: 2,
          actor: memberProfilePublisherV3,
        },
      },
    });
    const next = server.upgradeAggregate({ branchFrom: first, version: 2 });
    expect(makeAggregateSpec(first).contracts).toEqual({});
    expect(makeAggregateSpec(next).contracts).toEqual({});
    expect(next.contracts).toEqual({});
    expect(makeAggregateSpec(next).trustedContracts).toEqual({});
    expect(next.models).toEqual({});
    const selected =
      next.subscriptions.memberProfilePublisher.actor.exposedModels.profile;
    expect(selected).toBe(uniqueProfileV1);
    expect(selected.attributes.username).toEqual(
      sdk.primitives.text({ unique: true }),
    );
    expect(makeAggregateSpec(next).subscriptions).toMatchObject({
      memberProfilePublisher: {
        serviceName: 'users',
        serviceVersion: 2,
        actorName: 'memberProfilePublisher',
        actorVersion: 3,
      },
    });
    const rebuilt = server.upgradeAggregate({
      rebuildFrom: next,
      version: 3,
      subscriptions: { memberProfilePublisher: null },
    });
    expect(makeAggregateSpec(rebuilt).subscriptions).toBeUndefined();
    expect(rebuilt.models).toEqual({});
    expect(rebuilt.contracts).toEqual({});
    expect(rebuilt.actors).toEqual({});
    expect(makeAggregateSpec(rebuilt).contracts).toEqual({});
  });

  it('refuses a caller-selected Aggregate ID', () => {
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
        subscriptions: { memberProfilePublisher: forged },
      }),
    ).toThrow('aggregateId');
  });

  it.each(['profile', 'Profile'])(
    'rejects writes through a separate %s declaration naming the subscribed table',
    name => {
      const definition = sdk.defineModel({ name, abbreviation: 'pro' });
      const forged = sdk.makeModel({
        definition,
        version: 1,
        attributes: { username: sdk.primitives.text() },
        indexes: [],
      });
      const write = sdk.makeContract({
        definition: sdk.defineAggregateContract('write'),
        version: 1,
        payload: {
          profileId: sdk.modelId({ model: definition }),
          username: sdk.primitives.text(),
        },
        operations: { create: forged.operations.create },
        program: ({ payload, operations }) =>
          operations.create({
            resourceId: payload.profileId,
            attributes: { username: payload.username },
          }),
      });
      expect(() =>
        server.makeAggregate({
          definition: team,
          version: 1,
          actors: {},
          subscriptions: {
            memberProfilePublisher: {
              service: users,
              version: 1,
              actor: memberProfilePublisherV1,
            },
          },
          contracts: { write },
        }),
      ).toThrow(`Subscribed model ${name} is read-only`);
    },
  );
});
