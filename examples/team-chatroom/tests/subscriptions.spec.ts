import { describe, expect, expectTypeOf, it } from '@effect/vitest';
import { makeActorSpec } from '@zerospin/core/declaration/makeActorSpec';
import {
  makeAggregateSpec,
  makeServiceSpec,
} from '@zerospin/core/declaration/makeReleaseSpecs';
import { SystemSpecSchema } from '@zerospin/core/system/SystemSpecSchema';
import * as sdk from '@zerospin/sdk';
import * as server from '@zerospin/sdk/server';
import * as Schema from 'effect/Schema';

/* oxlint-disable eslint/no-restricted-imports -- Exercise Team Chatroom’s registered Aggregate and Session Actor. */
import { adminV1 } from '../src/zerospin/actors/adminV1.ts';
import { invitationPublisherV1 } from '../src/zerospin/actors/invitationPublisherV1.ts';
import {
  teamInvitation,
  teamInvitationV1,
} from '../src/zerospin/models/teamInvitationV1.ts';
import { team } from '../src/zerospin/team.ts';
/* oxlint-enable eslint/no-restricted-imports */

import { directoryPublisherCopyV1 } from './selection/directoryPublisherCopyV1.ts';
import { directoryPublisherV1 } from './selection/directoryPublisherV1.ts';
import { directorySearchV1 } from './selection/directorySearchV1.ts';
import { directoryTeamV2 } from './selection/directoryTeamV2.ts';
import { directoryTeamV3 } from './selection/directoryTeamV3.ts';
import { exposed } from './selection/exposedProfileV1.ts';
import { memberProfilePublisherCopyV1 } from './selection/memberProfilePublisherCopyV1.ts';
import { memberProfilePublisherV1 } from './selection/memberProfilePublisherV1.ts';
import {
  organizationAggregate,
  usersService,
} from './selection/mutualDefinitions.ts';
import { organization } from './selection/organizationV1.ts';
import {
  profileService,
  users as registeredUsers,
} from './selection/profileServiceV1.ts';
import { subscribedOrganizationV3 } from './selection/subscribedOrganizationV3.ts';
import { subscribedUsersV1 } from './selection/subscribedUsersV1.ts';

describe('Whole Actor subscriptions', () => {
  it.each(['copy', 'unchanged upgrade'])(
    'preserves the Users pin in an Organization %s',
    change => {
      const release =
        change === 'copy'
          ? { ...organization }
          : server.upgradeAggregate({ branchFrom: organization, version: 2 });
      expect(makeAggregateSpec(release).subscriptions).toEqual({
        memberProfilePublisher: {
          serviceName: 'users',
          serviceVersion: 1,
          actorName: 'memberProfilePublisher',
          actorVersion: 1,
        },
      });
      const source = release.subscriptions.memberProfilePublisher;
      expect(source.service).toBe(registeredUsers);
      expect(source.actor).toBe(memberProfilePublisherV1);
    },
  );

  it.each(['copy', 'unchanged upgrade'])(
    'preserves the Team pin in a Search %s',
    change => {
      const release =
        change === 'copy'
          ? { ...directorySearchV1 }
          : server.upgradeService({
              branchFrom: directorySearchV1,
              version: 2,
            });
      expect(makeServiceSpec(release).subscriptions).toEqual({
        directoryPublisher: {
          aggregateName: 'team',
          aggregateVersion: 2,
          actorName: 'directoryPublisher',
          actorVersion: 1,
        },
      });
      const source = release.subscriptions.directoryPublisher;
      expect(source.aggregate).toBe(team);
      expect(source.actor).toBe(directoryPublisherV1);
    },
  );

  it('composes mutually subscribed releases from standalone Actors', () => {
    const system = server.makeSystem({
      name: 'chatroom',
      aggregates: {
        organization: { releases: { 3: subscribedOrganizationV3 } },
      },
      services: { users: { releases: { 1: subscribedUsersV1 } } },
    });
    const spec = server.makeSystemSpec({ system });
    expect(Schema.is(SystemSpecSchema)(spec)).toBe(true);
    expect(spec.services.users?.releases[1]?.subscriptions).toEqual({
      directoryPublisher: {
        aggregateName: 'organization',
        aggregateVersion: 3,
        actorName: 'directoryPublisher',
        actorVersion: 1,
      },
    });
    expect(spec.aggregates.organization?.releases[3]?.subscriptions).toEqual({
      memberProfilePublisher: {
        serviceName: 'users',
        serviceVersion: 1,
        actorName: 'memberProfilePublisher',
        actorVersion: 1,
      },
    });
    const directory = subscribedUsersV1.models;
    expectTypeOf<keyof typeof directory>().toEqualTypeOf<
      'membership' | 'teamInvitation' | 'profile'
    >();
    expect(directory.membership).toBe(
      directoryPublisherV1.exposedModels.membership,
    );
    expect(directory.teamInvitation).toBe(
      directoryPublisherV1.exposedModels.teamInvitation,
    );
    const { profile } = subscribedOrganizationV3.models;
    expectTypeOf<keyof typeof profile.attributes>().toEqualTypeOf<'username'>();
    expect(profile).toBe(memberProfilePublisherV1.exposedModels.profile);
    expect(Object.keys(profile.attributes)).toEqual(['username']);
  });

  it('refuses an Aggregate publisher that relays a subscribed profile', () => {
    const db = sdk.makeQueryDbVersion({ models: { profile: exposed } });
    const profiles = server.makeActor({
      definition: server.defineAggregateActor({ name: 'profiles' }),
      version: 1,
      db,
      subscribable: true,
      exposedModels: { profile: exposed },
      selections: { profile: db.findMany(exposed) },
    });
    const organization = server.makeAggregate({
      definition: organizationAggregate,
      version: 1,
      actors: { profiles },
      subscriptions: {
        memberProfilePublisher: {
          service: registeredUsers,
          version: 1,
          actor: memberProfilePublisherV1,
        },
      },
    });
    expect(() =>
      server.makeSystem({
        name: 'chatroom',
        aggregates: { organization: { releases: { 1: organization } } },
        services: { users: { releases: { 1: profileService } } },
      }),
    ).toThrow('Actor profiles cannot republish subscribed model profile');
  });

  it('refuses a Service publisher relaying even a subset of subscribed invitation fields', () => {
    const db = sdk.makeQueryDbVersion({
      models: { teamInvitation: teamInvitationV1 },
    });
    const offers = server.makeActor({
      definition: server.defineServiceActor({ name: 'offers' }),
      version: 1,
      db,
      subscribable: true,
      selections: { teamInvitation: db.findMany(teamInvitationV1) },
      exposedModels: {
        teamInvitation: sdk.makeLimitedModel({
          definition: teamInvitation,
          version: 1,
          attributes: { status: teamInvitationV1.attributes.status },
          indexes: [],
        }),
      },
    });
    const search = server.makeService({
      definition: sdk.defineService({ name: 'search' }),
      version: 1,
      models: {},
      actors: { offers },
      subscriptions: {
        directoryPublisher: {
          aggregate: team,
          version: 2,
          actor: directoryPublisherV1,
        },
      },
    });
    const aggregates = { team: { releases: { 2: directoryTeamV2 } } };
    const refusal =
      'Actor offers cannot republish subscribed model teamInvitation';
    expect(() =>
      server.makeSystem({
        name: 'chatroom',
        aggregates,
        services: { search: { releases: { 1: search } } },
      }),
    ).toThrow(refusal);

    const spec = server.makeSystemSpec({
      system: server.makeSystem({
        name: 'chatroom',
        aggregates,
        services: { search: { releases: { 1: directorySearchV1 } } },
      }),
    });
    const owner = spec.services.search!;
    Object.assign(owner.actorVersions, {
      offers: { 1: makeActorSpec(offers) },
    });
    Object.assign(owner.releases[1]!.actors, { offers: 1 });
    expect(() => Schema.decodeUnknownSync(SystemSpecSchema)(spec)).toThrow(
      refusal,
    );
  });

  it('requires the canonical Actor key on each side of a subscription', () => {
    expect(() =>
      server.makeService({
        definition: usersService,
        version: 1,
        models: {},
        subscriptions: {
          directory: {
            aggregate: team,
            version: 2,
            actor: directoryPublisherV1,
          },
        },
      }),
    ).toThrow('Subscription key directory must match Actor directoryPublisher');
    expect(() =>
      server.makeAggregate({
        definition: organizationAggregate,
        version: 1,
        actors: {},
        subscriptions: {
          profiles: {
            service: registeredUsers,
            version: 1,
            actor: memberProfilePublisherV1,
          },
        },
      }),
    ).toThrow(
      'Subscription key profiles must match Actor memberProfilePublisher',
    );
  });

  it('requires the exposed model key to match the original model name', () => {
    const actor = server.upgradeActor({
      from: memberProfilePublisherV1,
      db: memberProfilePublisherV1.db,
      exposedModels: { profile: null, alias: exposed },
    });
    expect(() =>
      server.upgradeAggregate({
        rebuildFrom: organization,
        version: 2,
        subscriptions: {
          memberProfilePublisher: {
            service: registeredUsers,
            version: 2,
            actor,
          },
        },
      }),
    ).toThrow(
      'Expected a canonical exposed model for memberProfilePublisher.alias',
    );
  });

  it('refuses the same model exposed by two Actors', () => {
    expect(() =>
      server.makeService({
        definition: usersService,
        version: 1,
        models: {},
        subscriptions: {
          directoryPublisher: {
            aggregate: team,
            version: 2,
            actor: directoryPublisherV1,
          },
          invitationPublisher: {
            aggregate: team,
            version: 2,
            actor: invitationPublisherV1,
          },
        },
      }),
    ).toThrow('Duplicate subscribed model teamInvitation');
  });

  it.each([
    [
      'definition',
      { aggregate: sdk.defineAggregate({ name: 'team' }) },
      'registered Aggregate team@3',
    ],
    ['release', { version: 4 }, 'registered Aggregate team@4'],
    [
      'Actor',
      { actor: directoryPublisherCopyV1 },
      'Actor team@3.directoryPublisher@1',
    ],
  ] as const)(
    'rejects a different Aggregate %s at System composition',
    (_, patch, expected) => {
      const users = server.makeService({
        definition: usersService,
        version: 1,
        models: {},
        subscriptions: {
          directoryPublisher: {
            aggregate: team,
            version: 3,
            actor: directoryPublisherV1,
            ...patch,
          },
        },
      });
      expect(() =>
        server.makeSystem({
          name: 'chatroom',
          aggregates: {
            team: { releases: { 2: directoryTeamV2, 3: directoryTeamV3 } },
          },
          // @ts-expect-error The release case requests unregistered Team version 4.
          services: { users: { releases: { 1: users } } },
        }),
      ).toThrow(
        `Service subscription directoryPublisher requires the exact ${expected}`,
      );
    },
  );

  it.each([
    ['definition', { service: usersService }, 'registered Service users@1'],
    ['release', { version: 2 }, 'registered Service users@2'],
    [
      'Actor',
      { actor: memberProfilePublisherCopyV1 },
      'Actor users@1.memberProfilePublisher@1',
    ],
  ] as const)(
    'rejects a different Service %s at System composition',
    (_, patch, expected) => {
      const organization = server.makeAggregate({
        definition: organizationAggregate,
        version: 3,
        actors: {},
        subscriptions: {
          memberProfilePublisher: {
            service: registeredUsers,
            version: 1,
            actor: memberProfilePublisherV1,
            ...patch,
          },
        },
      });
      expect(() =>
        server.makeSystem({
          name: 'chatroom',
          // @ts-expect-error The release case requests unregistered Users version 2.
          aggregates: { organization: { releases: { 3: organization } } },
          services: { users: { releases: { 1: profileService } } },
        }),
      ).toThrow(
        `Aggregate subscription memberProfilePublisher requires the exact ${expected}`,
      );
    },
  );

  it('does not grant background access through an authenticated Actor', () => {
    expect(() =>
      server.makeService({
        definition: usersService,
        version: 1,
        models: {},
        subscriptions: {
          // @ts-expect-error A Session Actor requires authenticated user context.
          admin: { aggregate: team, version: 2, actor: adminV1 },
        },
      }),
    ).toThrow(
      'Subscription admin requires a read-only Actor without user authentication',
    );
  });
});
