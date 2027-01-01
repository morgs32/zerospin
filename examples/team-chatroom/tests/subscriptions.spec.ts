import { describe, expect, expectTypeOf, it } from '@effect/vitest';
import { makeActorSpec } from '@zerospin/core/declaration/makeActorSpec';
import { makeReleaseSpec } from '@zerospin/core/declaration/makeReleaseSpec';
import {
  makeAggregateSpec,
  makeServiceSpec,
} from '@zerospin/core/declaration/makeReleaseSpecs';
import { ReleaseSpecSchema } from '@zerospin/core/declaration/ReleaseSpecSchemas';
import { makeResourceDbConfig } from '@zerospin/core/drizzle/make/makeDbConfig/makeDbConfig';
import { makeServiceSessionDefinition } from '@zerospin/core/serviceSession/make/makeServiceSessionDefinition';
import { projectModelSpec } from '@zerospin/core/system/project/projectModelSpec';
import { SystemSpecSchema } from '@zerospin/core/system/SystemSpecSchema';
import * as sdk from '@zerospin/sdk';
import * as server from '@zerospin/sdk/server';
import * as Schema from 'effect/Schema';
import { assert, type Equals } from 'tsafe';

/* oxlint-disable eslint/no-restricted-imports -- Exercise Team Chatroom’s registered Aggregate and Session Actor. */
import { adminV1 } from '../src/zerospin/actors/adminV1.ts';
import { invitationPublisherV1 } from '../src/zerospin/actors/invitationPublisherV1.ts';
import { memberIdentity } from '../src/zerospin/memberIdentity.ts';
import { teamAdminV1 } from '../src/zerospin/models/teamAdminV1.ts';
import {
  teamInvitation,
  teamInvitationV1,
} from '../src/zerospin/models/teamInvitationV1.ts';
import { team } from '../src/zerospin/team.ts';
import { teamV1 } from '../src/zerospin/teamV1.ts';
import { teamV2 } from '../src/zerospin/teamV2.ts';
import { usersV1 } from '../src/zerospin/usersV1.ts';
import { userV1 } from '../src/zerospin/userV1.ts';
import { VerifiedEmailProviderLive } from '../src/zerospin/verifiedEmailProvider.ts';
/* oxlint-enable eslint/no-restricted-imports */

import { directoryPublisherCopyV1 } from './selection/directoryPublisherCopyV1.ts';
import { directoryPublisherV1 } from './selection/directoryPublisherV1.ts';
import { directorySearchV1 } from './selection/directorySearchV1.ts';
import { directoryTeamV2 } from './selection/directoryTeamV2.ts';
import { directoryTeamV3 } from './selection/directoryTeamV3.ts';
import { exposed } from './selection/exposedProfileV1.ts';
import { linkedNoteV1 } from './selection/linkedNoteV1.ts';
import { memberProfilePublisherCopyV1 } from './selection/memberProfilePublisherCopyV1.ts';
import { memberProfilePublisherV1 } from './selection/memberProfilePublisherV1.ts';
import {
  organizationAggregate,
  usersService,
} from './selection/mutualDefinitions.ts';
import { noteSearchV1 } from './selection/noteSearchV1.ts';
import { noteV1 } from './selection/noteV1.ts';
import { organization } from './selection/organizationV1.ts';
import {
  profileService,
  users as registeredUsers,
} from './selection/profileServiceV1.ts';
import { subscribedOrganizationV3 } from './selection/subscribedOrganizationV3.ts';
import { subscribedUsersV1 } from './selection/subscribedUsersV1.ts';

const privateContracts = {
  startSubscription: expect.objectContaining({
    commandName: 'startSubscription',
    version: 1,
  }),
  applySubscriptionDelta: expect.objectContaining({
    commandName: 'applySubscriptionDelta',
    version: 1,
  }),
  endSubscription: expect.objectContaining({
    commandName: 'endSubscription',
    version: 1,
  }),
};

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
          contracts: privateContracts,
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
          contracts: privateContracts,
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
        contracts: privateContracts,
      },
    });
    expect(spec.aggregates.organization?.releases[3]?.subscriptions).toEqual({
      memberProfilePublisher: {
        serviceName: 'users',
        serviceVersion: 1,
        actorName: 'memberProfilePublisher',
        actorVersion: 1,
        contracts: privateContracts,
      },
    });
    expect(Object.keys(subscribedUsersV1.models)).toEqual(['profile']);
    expect(Object.keys(subscribedOrganizationV3.models)).toEqual([
      'membership',
      'teamInvitation',
    ]);
    const directory = sdk.makeQueryDbVersion(subscribedUsersV1).models;
    expectTypeOf<keyof typeof directory>().toEqualTypeOf<
      'membership' | 'teamInvitation' | 'profile'
    >();
    expect(directory.membership).toBe(
      directoryPublisherV1.exposedModels.membership,
    );
    expect(directory.teamInvitation).toBe(
      directoryPublisherV1.exposedModels.teamInvitation,
    );
    const { profile } = sdk.makeQueryDbVersion(subscribedOrganizationV3).models;
    expectTypeOf<keyof typeof profile.attributes>().toEqualTypeOf<'username'>();
    expect(profile).toBe(memberProfilePublisherV1.exposedModels.profile);
    expect(Object.keys(profile.attributes)).toEqual(['username']);

    const inventory = { membership: 1, teamInvitation: 1, profile: 1 };
    const users = spec.services.users!;
    const organization = spec.aggregates.organization!;
    expect(users.releases[1]?.models).toEqual(inventory);
    expect(organization.releases[3]?.models).toEqual(inventory);
    const isolatedUsers = makeReleaseSpec(subscribedUsersV1);
    const isolatedOrganization = makeReleaseSpec(subscribedOrganizationV3);
    expect(isolatedUsers.models).toEqual(users.modelVersions);
    expect(isolatedOrganization.models).toEqual(organization.modelVersions);
    expect(isolatedUsers.models.teamInvitation?.[1]?.modelName).toBe(
      'teamInvitation',
    );
    expect(isolatedOrganization.models.profile?.[1]?.attributes).toEqual([
      'username',
    ]);
    expect(Schema.is(ReleaseSpecSchema)(isolatedUsers)).toBe(true);
    expect(Schema.is(ReleaseSpecSchema)(isolatedOrganization)).toBe(true);
  });

  it('refuses an explicit trusted grant for a private subscription command', () => {
    const isolated = makeReleaseSpec(subscribedUsersV1);
    assert('service' in isolated);
    const binding = { startSubscription: 1 };
    expect(isolated.service.contracts).toEqual({});
    expect(isolated.service.trustedContracts).toEqual({});
    const decode = Schema.decodeUnknownSync(ReleaseSpecSchema);
    expect(() => decode(isolated)).not.toThrow();
    Object.assign(isolated.service.trustedContracts, binding);
    expect(() => decode(isolated)).toThrow(
      'Trusted contract grant must match its exact release binding',
    );
  });

  it('rejects a private contract that diverges from its siblings', () => {
    const isolated = structuredClone(makeReleaseSpec(subscribedUsersV1));
    assert('service' in isolated);
    const { contracts } = isolated.service.subscriptions!.directoryPublisher!;
    Object.assign(contracts.endSubscription, { operations: [] });
    expect(() => Schema.decodeUnknownSync(ReleaseSpecSchema)(isolated)).toThrow(
      'Subscription directoryPublisher private contracts must use its exact models and operations',
    );
  });

  it('checks the operations even when all private contracts agree', () => {
    const isolated = structuredClone(makeReleaseSpec(subscribedOrganizationV3));
    assert('aggregate' in isolated);
    const { contracts } =
      isolated.aggregate.subscriptions!.memberProfilePublisher!;
    for (const contract of Object.values(contracts)) {
      Object.assign(contract, { operations: [] });
    }
    expect(() => Schema.decodeUnknownSync(ReleaseSpecSchema)(isolated)).toThrow(
      'Subscription memberProfilePublisher requires its exact model operations',
    );
  });

  it('accepts a private operation schema with reordered object keys', () => {
    const spec = structuredClone(makeReleaseSpec(subscribedUsersV1));
    assert('service' in spec);
    const { contracts } = spec.service.subscriptions!.directoryPublisher!;
    const decode = Schema.decodeUnknownSync(ReleaseSpecSchema, {
      onExcessProperty: 'error',
    });
    const original = Schema.decodeUnknownSync(Schema.JsonObject)(
      contracts.startSubscription.operationsJsonSchema,
    );
    Object.assign(contracts.endSubscription, {
      operationsJsonSchema: Object.fromEntries(
        Object.entries(original).reverse(),
      ),
    });
    expect(() => decode(spec)).not.toThrow();
  });

  it('refuses a different operation verb in an isolated Service release', () => {
    const spec = structuredClone(makeReleaseSpec(subscribedUsersV1));
    assert('service' in spec);
    const decode = Schema.decodeUnknownSync(ReleaseSpecSchema, {
      onExcessProperty: 'error',
    });
    expect(() => decode(spec)).not.toThrow();

    const { contracts } = spec.service.subscriptions!.directoryPublisher!;
    const original = JSON.stringify(
      contracts.startSubscription.operationsJsonSchema,
    );
    const changed = original.replace('"enum":["create"]', '"enum":["move"]');
    expect(changed).not.toBe(original);
    const operationsJsonSchema = JSON.parse(changed) as unknown;
    for (const contract of Object.values(contracts)) {
      Object.assign(contract, { operationsJsonSchema });
    }
    expect(() => decode(spec)).toThrow(
      'Subscription directoryPublisher requires its exact operation schema',
    );
  });

  it('refuses a different model’s operation schema even when all private contracts agree', () => {
    const system = server.makeSystem({
      name: 'chatroom',
      aggregates: {
        organization: { releases: { 3: subscribedOrganizationV3 } },
      },
      services: { users: { releases: { 1: subscribedUsersV1 } } },
    });
    const spec = structuredClone(server.makeSystemSpec({ system }));
    const decode = Schema.decodeUnknownSync(SystemSpecSchema, {
      onExcessProperty: 'error',
    });
    const { contracts } =
      spec.aggregates.organization!.releases[3]!.subscriptions!
        .memberProfilePublisher!;
    expect(() => decode(spec)).not.toThrow();

    const { operationsJsonSchema } =
      spec.services.users!.releases[1]!.subscriptions!.directoryPublisher!
        .contracts.startSubscription;
    expect(operationsJsonSchema).not.toEqual(
      contracts.startSubscription.operationsJsonSchema,
    );
    for (const contract of Object.values(contracts)) {
      Object.assign(contract, { operationsJsonSchema });
    }
    expect(() => decode(spec)).toThrow(
      'Subscription memberProfilePublisher requires its exact operation schema',
    );
  });

  it('checks the exposed fields even when all private contracts agree', () => {
    const isolated = structuredClone(makeReleaseSpec(subscribedOrganizationV3));
    assert('aggregate' in isolated);
    const { contracts } =
      isolated.aggregate.subscriptions!.memberProfilePublisher!;
    for (const contract of Object.values(contracts)) {
      Reflect.deleteProperty(contract.models.profile!.fields, 'username');
    }
    expect(() => Schema.decodeUnknownSync(ReleaseSpecSchema)(isolated)).toThrow(
      'Subscription memberProfilePublisher requires profile.username',
    );
  });

  it('rejects a query database mixing Service and Aggregate subscriptions', () => {
    expect(() =>
      sdk.makeQueryDbVersion({
        models: {},
        // @ts-expect-error One release cannot subscribe to both kinds of publisher.
        subscriptions: {
          ...organization.subscriptions,
          ...directorySearchV1.subscriptions,
        },
      }),
    ).toThrow(/^Subscriptions require exactly one publisher kind per release$/);
  });

  describe('References to a subscribed invitation', () => {
    const invalid =
      'Owned field note.invitationId cannot reference subscribed model teamInvitation';
    const declarations = {
      models: { note: linkedNoteV1 },
      subscriptions: noteSearchV1.subscriptions,
    };

    it('rejects an owned foreign key on a Service release', () => {
      expect(() =>
        server.makeService({
          definition: noteSearchV1.definition,
          version: 1,
          subscriptions: declarations.subscriptions,
          // @ts-expect-error The referenced model must belong to the same owner.
          models: declarations.models,
        }),
      ).toThrow(invalid);
    });

    it('rejects the foreign key when creating the resource schema', () => {
      expect(() => makeResourceDbConfig(declarations)).toThrow(invalid);
    });

    it('rejects the foreign key when creating the query database', () => {
      expect(() => sdk.makeQueryDbVersion(declarations)).toThrow(invalid);
    });

    it('allows the ID and rejects the foreign key in a Service Session', () => {
      const session = {
        identity: memberIdentity,
        systemName: 'chatroom',
        serviceName: 'search',
        serviceVersion: 1,
        actorName: 'reader',
        actorVersion: 1,
        sessionName: 'search',
        aggregateModels: { teamInvitation: teamInvitationV1 },
      };
      expect(() =>
        makeServiceSessionDefinition({
          ...session,
          models: { note: linkedNoteV1 },
        }),
      ).toThrow(invalid);
      expect(
        makeServiceSessionDefinition({ ...session, models: { note: noteV1 } })
          .models.note,
      ).toBe(noteV1);
    });

    it('allows the ID and rejects the foreign key in a ReleaseSpec', () => {
      const spec = makeReleaseSpec(noteSearchV1);
      expect(Schema.is(ReleaseSpecSchema)(spec)).toBe(true);
      Object.assign(spec.models.note!, { 1: projectModelSpec(linkedNoteV1) });
      expect(() => Schema.decodeUnknownSync(ReleaseSpecSchema)(spec)).toThrow(
        invalid,
      );
    });

    it('allows the ID and rejects the foreign key in a SystemSpec', () => {
      const system = server.makeSystem({
        name: 'chatroom',
        aggregates: { team: { releases: { 2: directoryTeamV2 } } },
        services: { search: { releases: { 1: noteSearchV1 } } },
      });
      const spec = server.makeSystemSpec({ system });
      expect(Schema.is(SystemSpecSchema)(spec)).toBe(true);
      Object.assign(spec.services.search!.modelVersions.note!, {
        1: projectModelSpec(linkedNoteV1),
      });
      expect(() => Schema.decodeUnknownSync(SystemSpecSchema)(spec)).toThrow(
        invalid,
      );
    });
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
    ).toThrow('Read projection key alias must match its model');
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

describe('Explicit model ownership on upgrade', () => {
  it.each([
    ['teamAdmin', { teamInvitation: teamInvitationV1 }],
    ['teamInvitation', { teamAdmin: teamAdminV1 }],
  ] as const)('cannot adopt Team V2 without %s', (missing, models) => {
    expect(() =>
      server.upgradeAggregate({
        rebuildFrom: teamV1,
        version: 2,
        models,
        actors: teamV2.actors,
        extensions: teamV2.extensions,
        layer: VerifiedEmailProviderLive,
      }),
    ).toThrow(
      `Extension acceptInvitation read model ${missing} is unavailable`,
    );
  });

  it.each([
    ['branchFrom', { branchFrom: organization }],
    ['rebuildFrom', { rebuildFrom: organization }],
  ] as const)(
    '%s cannot retain profile through the Member read',
    (_, predecessor) => {
      const next = server.upgradeAggregate({
        ...predecessor,
        version: 2,
        subscriptions: { memberProfilePublisher: null },
      });
      assert<Equals<Extract<'profile', keyof typeof next.models>, never>>();
      expect(next.models).not.toHaveProperty('profile');
      expect(() =>
        server.makeSystem({
          name: 'chatroom',
          aggregates: {
            organization: { releases: { 1: organization, 2: next } },
          },
          services: { users: { releases: { 1: profileService } } },
        }),
      ).toThrow('Aggregate organization@2 read model profile is unavailable');
    },
  );

  it.each([
    ['branchFrom', { branchFrom: usersV1 }],
    ['rebuildFrom', { rebuildFrom: usersV1 }],
  ] as const)(
    '%s cannot retain teamInvitation through the Account read',
    (_, predecessor) => {
      const next = server.upgradeService({
        ...predecessor,
        version: 2,
        subscriptions: { invitationPublisher: null },
      });
      assert<
        Equals<Extract<'teamInvitation', keyof typeof next.models>, never>
      >();
      expect(next.models).not.toHaveProperty('teamInvitation');
      expect(() =>
        server.makeSystem({
          name: 'chatroom',
          aggregates: {
            team: { scheduleDispatcher: 2, releases: { 1: teamV1, 2: teamV2 } },
            user: { releases: { 1: userV1 } },
          },
          services: { users: { releases: { 1: usersV1, 2: next } } },
        }),
      ).toThrow(
        'Actor account database model teamInvitation must reference users@2',
      );
    },
  );

  it('checks a Service Actor read against the declared models', () => {
    const empty = server.makeService({
      definition: registeredUsers,
      version: 1,
      models: {},
    });
    const next = server.upgradeService({
      branchFrom: empty,
      version: 2,
      actors: {
        memberProfilePublisher: {
          actor: memberProfilePublisherV1,
          selections: db => {
            assert<
              Equals<
                typeof db.models.profile,
                typeof profileService.models.profile
              >
            >();
            return {};
          },
        },
      },
    });
    assert<Equals<Extract<'profile', keyof typeof next.models>, never>>();
    expect(next.models).toEqual({});
    expect(() =>
      server.makeSystem({
        name: 'chatroom',
        aggregates: {},
        services: { users: { releases: { 1: empty, 2: next } } },
      }),
    ).toThrow(
      'Actor memberProfilePublisher database model profile must reference users@2',
    );
  });
});
