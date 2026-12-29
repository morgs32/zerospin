import { describe, expect, expectTypeOf, it } from '@effect/vitest';
import * as sdk from '@zerospin/sdk';
import * as server from '@zerospin/sdk/server';

/* oxlint-disable eslint/no-restricted-imports -- Exercise Team Chatroom’s registered Aggregate and Session Actor. */
import { adminV1 } from '../src/zerospin/actors/adminV1.ts';
import { team } from '../src/zerospin/team.ts';
/* oxlint-enable eslint/no-restricted-imports */

import { directoryCopyV1 } from './selection/directoryCopyV1.ts';
import { directoryTeamV2 } from './selection/directoryTeamV2.ts';
import { directoryTeamV3 } from './selection/directoryTeamV3.ts';
import { directory as directoryV1 } from './selection/directoryV1.ts';
import { memberProfilesCopyV1 } from './selection/memberProfilesCopyV1.ts';
import { memberProfiles as memberProfilesV1 } from './selection/memberProfilesV1.ts';
import {
  organizationAggregate,
  usersService,
} from './selection/mutualDefinitions.ts';
import {
  profileService,
  users as registeredUsers,
} from './selection/profileServiceV1.ts';
import { subscribedOrganizationV3 } from './selection/subscribedOrganizationV3.ts';
import { subscribedUsersV1 } from './selection/subscribedUsersV1.ts';

describe('Whole Actor subscriptions', () => {
  it('composes mutually subscribed releases from standalone Actors', () => {
    const system = server.makeSystem({
      name: 'chatroom',
      aggregates: {
        organization: { releases: { 3: subscribedOrganizationV3 } },
      },
      services: { users: { releases: { 1: subscribedUsersV1 } } },
    });
    const spec = server.makeSystemSpec({ system });
    expect(spec.services.users?.releases[1]?.subscriptions).toEqual({
      organizations: {
        aggregateName: 'organization',
        aggregateVersion: 3,
        actorName: 'directory',
        actorVersion: 1,
      },
    });
    expect(spec.aggregates.organization?.releases[3]?.subscriptions).toEqual({
      profiles: {
        serviceName: 'users',
        serviceVersion: 1,
        actorName: 'memberProfiles',
        actorVersion: 1,
      },
    });
    const { organizations } = subscribedUsersV1.subscriptions;
    expectTypeOf<keyof typeof organizations>().toEqualTypeOf<
      'membership' | 'teamInvitation'
    >();
    expectTypeOf<typeof organizations.teamInvitation.operations>().toBeNever();
    expectTypeOf(organizations.teamInvitation.attributes).not.toHaveProperty(
      'requestedByUserId',
    );
    expectTypeOf(organizations.teamInvitation.attributes).toHaveProperty(
      'aggregateId',
    );
    expectTypeOf(organizations.teamInvitation.attributes).toHaveProperty(
      'resourceId',
    );
    expect(organizations.membership).toBe(
      subscribedUsersV1.models.organizations_membership,
    );
    expect(organizations.teamInvitation.attributes).not.toHaveProperty(
      'requestedByUserId',
    );
    const { profiles } = subscribedOrganizationV3.subscriptions;
    expectTypeOf<
      keyof typeof profiles.profile.attributes
    >().toEqualTypeOf<'username'>();
    expectTypeOf<typeof profiles.profile.operations>().toBeNever();
    expect(Object.keys(profiles.profile.attributes)).toEqual(['username']);
    expect(() => profiles.profile.operations).toThrow('read-only');
  });

  it('isolates the same model names in independent namespaces', () => {
    const source = {
      aggregate: organizationAggregate,
      version: 3,
      actor: directoryV1,
    };
    const users = server.makeService({
      definition: usersService,
      version: 1,
      models: {},
      subscriptions: { primary: source, secondary: source },
    });
    const { primary, secondary } = users.subscriptions;
    expectTypeOf(
      primary.membership.modelName,
    ).toEqualTypeOf<'primary_membership'>();
    expectTypeOf(
      secondary.membership.modelName,
    ).toEqualTypeOf<'secondary_membership'>();
    expect(primary.membership).not.toBe(secondary.membership);
    expect(primary.membership).toBe(users.models.primary_membership);
    expect(secondary.membership).toBe(users.models.secondary_membership);
    expect(Object.keys(users.models).sort()).toEqual([
      'primary_membership',
      'primary_teamInvitation',
      'secondary_membership',
      'secondary_teamInvitation',
    ]);
  });

  it.each([
    [
      'definition',
      { aggregate: sdk.defineAggregate({ name: 'team' }) },
      'registered Aggregate team@3',
    ],
    ['release', { version: 4 }, 'registered Aggregate team@4'],
    ['Actor', { actor: directoryCopyV1 }, 'Actor team@3.directory@1'],
  ] as const)(
    'rejects a different Aggregate %s at System composition',
    (_, patch, expected) => {
      const users = server.makeService({
        definition: usersService,
        version: 1,
        models: {},
        subscriptions: {
          organizations: {
            aggregate: team,
            version: 3,
            actor: directoryV1,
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
        `Service subscription organizations requires the exact ${expected}`,
      );
    },
  );

  it.each([
    ['definition', { service: usersService }, 'registered Service users@1'],
    ['release', { version: 2 }, 'registered Service users@2'],
    [
      'Actor',
      { actor: memberProfilesCopyV1 },
      'Actor users@1.memberProfiles@1',
    ],
  ] as const)(
    'rejects a different Service %s at System composition',
    (_, patch, expected) => {
      const organization = server.makeAggregate({
        definition: organizationAggregate,
        version: 3,
        actors: {},
        subscriptions: {
          profiles: {
            service: registeredUsers,
            version: 1,
            actor: memberProfilesV1,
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
        `Aggregate subscription profiles requires the exact ${expected}`,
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
          admins: { aggregate: team, version: 2, actor: adminV1 },
        },
      }),
    ).toThrow(
      'Subscription admins requires a read-only Actor without user authentication',
    );
  });
});
