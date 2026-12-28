import { assert, describe, expect, it } from '@effect/vitest';
import {
  constructAggregateActor,
  constructServiceActor,
} from '@zerospin/core/actor/constructActor';
import { makeReleaseSpec } from '@zerospin/core/declaration/makeReleaseSpec';
import { ReleaseSpecSchema } from '@zerospin/core/declaration/ReleaseSpecSchemas';
import { selectionCommandName } from '@zerospin/core/models/selectionInput';
import { getReleaseDependencies } from '@zerospin/core/system/getReleaseDependencies';
import {
  getAggregateSelectionSubscriptions,
  validateAggregateSelectionBinding,
} from '@zerospin/core/system/selectionSubscriptions';
import { SystemSpecSchema } from '@zerospin/core/system/SystemSpecSchema';
import * as sdk from '@zerospin/sdk';
import * as server from '@zerospin/sdk/server';
import * as Effect from 'effect/Effect';
import * as Schema from 'effect/Schema';

/* oxlint-disable eslint/no-restricted-imports -- Exercise the Team’s own publication and grants. */
import { adminV1 } from '../src/zerospin/actors/adminV1.ts';
import { invitationDirectoryV1 } from '../src/zerospin/actors/invitationDirectoryV1.ts';
import { membershipV1 } from '../src/zerospin/models/membershipV1.ts';
import { publishedInvitationV1 } from '../src/zerospin/models/publishedInvitationV1.ts';
import { teamInvitationV1 } from '../src/zerospin/models/teamInvitationV1.ts';
import { system } from '../src/zerospin/system.ts';
import { team } from '../src/zerospin/team.ts';
import { teamV2 } from '../src/zerospin/teamV2.ts';
import { users } from '../src/zerospin/users.ts';
import { usersV1 } from '../src/zerospin/usersV1.ts';
/* oxlint-enable eslint/no-restricted-imports */

describe('Team invitation publication', () => {
  const { name, version, db, selections, publication } = invitationDirectoryV1;
  const declaration = { version, db, selections, publication };
  const key = {
    systemId: 'sys_chatroom',
    aggregateName: 'team',
    aggregateVersion: 2,
    aggregateId: 'acme',
    serviceName: 'users',
    serviceVersion: 1,
  };

  it('shares a directory across independent consumers without pinning either on the Actor', () => {
    const next = server.upgradeActor({ from: invitationDirectoryV1 });
    expect(next.publication.exposedModels.teamInvitation).toBe(
      publishedInvitationV1,
    );
    expect(next).not.toHaveProperty('authentication');
    expect(next).not.toHaveProperty('session');
    expect(next.contracts).toEqual({});
    const search = server.makeService({
      definition: sdk.defineService({ name: 'search' }),
      version: 1,
      models: {},
      imports: { teamInvitation: usersV1.models.teamInvitation },
    });
    const spec = server.makeSystemSpec({
      system: server.makeSystem({
        ...system,
        services: { ...system.services, search: { releases: { 1: search } } },
      }),
    });
    expect(Schema.is(SystemSpecSchema)(spec)).toBe(true);
    const bindings = getAggregateSelectionSubscriptions(spec, key);
    expect(bindings).toEqual(
      ['search', 'users'].map(serviceName => ({
        ...key,
        serviceName,
        actorName: name,
        actorVersion: 1,
        namespace: 'teamInvitations',
      })),
    );
  });

  it('keeps publication and generated grants out of the direct and credential APIs', () => {
    const url = 'https://example.org';
    const direct = server.makeSystemApi({ url, secretKey: 'test' });
    const credential = server.makeActorApi({ url });
    for (const api of [direct, credential]) {
      const actors = api.getAggregateApi(teamV2, 'red').actors;
      expect(actors).toHaveProperty('admin');
      // @ts-expect-error The publishing Actor is absent from both APIs.
      expect(actors.invitationDirectory).toBeUndefined();
    }
    const service = direct.getServiceApi(usersV1);
    const systemActor = Reflect.get(service.actors, 'system');
    expect(systemActor?.()).not.toHaveProperty(
      selectionCommandName('teamInvitations'),
    );
    expect(credential.getServiceApi(usersV1).actors).not.toHaveProperty(
      'system',
    );
  });

  it.each([
    ['authentication', { authentication: adminV1.authentication }],
    ['authorization', { authorize: adminV1.authorize }],
    ['Session', { session: adminV1.session }],
    ['grants', { contracts: adminV1.contracts }],
    ['deprecated grants', { deprecated: { contracts: adminV1.contracts } }],
  ] as const)('refuses publication with %s', (_, fields) => {
    expect(() =>
      constructAggregateActor(name, { ...declaration, ...fields }),
    ).toThrow('Publication requires a read-only Actor');
  });

  it('refuses publications from both System Actors', () => {
    expect(() => constructAggregateActor('system', declaration)).toThrow(
      'Publication requires a read-only Actor',
    );
    expect(() => constructServiceActor('system', declaration)).toThrow(
      'Publication requires a read-only Actor',
    );
  });

  it('keeps the portable release limited to the published invitation fields', () => {
    const spec = makeReleaseSpec(teamV2);
    const actor = spec.actors[name];
    assert(actor?.publication);
    expect(Schema.is(ReleaseSpecSchema)(spec)).toBe(true);
    expect(actor.publication).toMatchObject({
      exposedModels: {
        teamInvitation: {
          attributes: Object.keys(publishedInvitationV1.attributes).sort(),
        },
      },
    });
    for (const invalid of [
      { session: { exposedModels: {}, initialize: false } },
      { contracts: { inviteMember: 1 } },
      { selections: {} },
      { publication: { ...actor.publication, exposedModels: {} } },
    ]) {
      expect(
        Schema.is(ReleaseSpecSchema)({
          ...spec,
          actors: { ...spec.actors, [name]: { ...actor, ...invalid } },
        }),
      ).toBe(false);
    }
  });

  it('requires a complete import from the exact published release and namespace', () => {
    const models = {
      teamInvitation: teamInvitationV1,
      membership: membershipV1,
    };
    const directoryDb = sdk.makeQueryDbVersion({ models });
    const directory = server.makeActor({
      definition: server.defineAggregateActor({ name: 'directory' }),
      version: 1,
      db: directoryDb,
      selections: {
        teamInvitation: directoryDb.findMany(teamInvitationV1),
        membership: directoryDb.findMany(membershipV1),
      },
      publication: {
        exposedModels: {
          teamInvitation: publishedInvitationV1,
          membership: membershipV1,
        },
      },
    });
    const source = server.makeAggregate({
      definition: team,
      version: 2,
      actors: { directory },
      models,
    });
    const pin = {
      aggregate: team,
      aggregateVersion: 2,
      actorName: 'directory',
      actorVersion: 1,
      namespace: 'offers',
    };
    const teamInvitation = sdk.importAggregateSelection({
      ...pin,
      model: publishedInvitationV1,
    });
    const membership = sdk.importAggregateSelection({
      ...pin,
      model: membershipV1,
    });
    const consumer = { definition: users, version: 1, models: {} } as const;
    const aggregates = { team: { releases: { 2: source } } };
    const partial = server.makeService({
      ...consumer,
      imports: { teamInvitation },
    });
    expect(() =>
      server.makeSystem({
        name: 'chatroom',
        aggregates,
        services: { users: { releases: { 1: partial } } },
      }),
    ).toThrow('Import offers must include the whole directory selection');
    const next = server.upgradeAggregate({ branchFrom: source, version: 3 });
    const split = server.makeService({
      ...consumer,
      imports: {
        teamInvitation,
        membership: sdk.importAggregateSelection({
          ...pin,
          aggregateVersion: 3,
          model: membershipV1,
        }),
      },
    });
    expect(() =>
      server.makeSystem({
        name: 'chatroom',
        aggregates: { team: { releases: { 2: source, 3: next } } },
        services: { users: { releases: { 1: split } } },
      }),
    ).toThrow('Conflicting selection namespace offers');
    const complete = server.makeService({
      ...consumer,
      imports: { teamInvitation, membership },
    });
    const spec = server.makeSystemSpec({
      system: server.makeSystem({
        name: 'chatroom',
        aggregates,
        services: { users: { releases: { 1: complete } } },
      }),
    });
    expect(Schema.is(SystemSpecSchema)(spec)).toBe(true);
    expect(getAggregateSelectionSubscriptions(spec, key)).toHaveLength(1);
    expect(spec.services.users?.releases[1]?.contracts).toEqual({
      importSelection_offers: 1,
    });
    expect(
      getReleaseDependencies(spec, {
        aggregateName: 'team',
        aggregateVersion: 2,
      }),
    ).toEqual([
      {
        caller: 'directory.offers',
        binding: 'command',
        release: { serviceName: 'users', serviceVersion: 1 },
        contractName: 'importSelection_offers',
        contractVersion: 1,
      },
    ]);
    const imported = spec.services.users?.releases[1]?.imports?.membership;
    assert(imported);
    Object.assign(imported, { namespace: 'members' });
    expect(() => Schema.decodeUnknownSync(SystemSpecSchema)(spec)).toThrow(
      'must match its exact Aggregate publication',
    );
  });

  it.effect.each([
    { field: 'System', patch: { systemId: 'sys_other' } },
    { field: 'Aggregate', patch: { aggregateName: 'other' } },
    { field: 'Aggregate release', patch: { aggregateVersion: 1 } },
    { field: 'Aggregate instance', patch: { aggregateId: 'beacon' } },
    { field: 'Service', patch: { serviceName: 'search' } },
    { field: 'Service release', patch: { serviceVersion: 2 } },
    { field: 'Actor', patch: { actorName: 'admin' } },
    { field: 'Actor release', patch: { actorVersion: 2 } },
    { field: 'namespace', patch: { namespace: 'other' } },
    { field: 'model', patch: { modelName: 'teamInvitation' } },
  ] as const)('refuses a changed $field binding before delivery', ({ patch }) =>
    Effect.gen(function* () {
      const spec = server.makeSystemSpec({ system });
      const [binding] = getAggregateSelectionSubscriptions(spec, key);
      assert(binding);
      const error = yield* Effect.flip(
        validateAggregateSelectionBinding({
          spec,
          key,
          binding: { ...binding, ...patch },
        }),
      );
      expect(error.code).toBe(
        'modelName' in patch
          ? 'selection-binding-invalid'
          : 'selection-binding-mismatch',
      );
    }),
  );

  it('refuses a consumer without its registered Aggregate source', () => {
    expect(() => server.makeSystem({ ...system, aggregates: {} })).toThrow(
      'Service import teamInvitation requires the exact registered Aggregate team@2',
    );
  });

  it.each([
    ['branch', { branchFrom: usersV1 }],
    ['rebuild', { rebuildFrom: usersV1 }],
  ] as const)(
    'allows a Users %s to replay its inherited Team import',
    (_, predecessor) => {
      const usersV2 = server.upgradeService({ ...predecessor, version: 2 });
      const upgraded = server.makeSystem({
        ...system,
        services: { users: { releases: { 1: usersV1, 2: usersV2 } } },
      });
      const spec = server.makeSystemSpec({ system: upgraded });
      const releases = spec.services.users?.releases;
      const inherited = releases?.[2]?.imports?.teamInvitation;
      assert(inherited);
      expect(inherited).toEqual(releases?.[1]?.imports?.teamInvitation);
      const decode = Schema.decodeUnknownSync(SystemSpecSchema);
      expect(() => decode(spec)).not.toThrow();
      expect(
        getAggregateSelectionSubscriptions(spec, key).map(
          item => item.serviceVersion,
        ),
      ).toEqual([1]);
      Object.assign(inherited, { aggregateVersion: 1 });
      expect(() => decode(spec)).toThrow(
        'Service import teamInvitation must match its exact Aggregate publication',
      );
    },
  );

  it('leaves a new Team release unsubscribed until a consumer pins it', () => {
    const teamV3 = server.upgradeAggregate({ branchFrom: teamV2, version: 3 });
    const spec = server.makeSystemSpec({
      system: server.makeSystem({
        ...system,
        aggregates: {
          ...system.aggregates,
          team: { releases: { ...system.aggregates.team.releases, 3: teamV3 } },
        },
      }),
    });
    expect(Schema.is(SystemSpecSchema)(spec)).toBe(true);
    expect(
      getAggregateSelectionSubscriptions(spec, { ...key, aggregateVersion: 3 }),
    ).toEqual([]);
  });

  it('rejects a portable Service pin or model that differs from the publication', () => {
    const spec = server.makeSystemSpec({ system });
    const service = spec.services.users;
    const imported = service?.releases[1]?.imports?.teamInvitation;
    const model = service?.modelVersions.teamInvitation?.[1];
    assert(imported && model);
    const decode = Schema.decodeUnknownSync(SystemSpecSchema);
    expect(() => decode(spec)).not.toThrow();
    const mismatch =
      'Service import teamInvitation must match its exact Aggregate publication';
    Object.assign(imported, { actorVersion: 2 });
    expect(() => decode(spec)).toThrow(mismatch);
    Object.assign(imported, { actorVersion: 1 });
    Object.assign(model, {
      attributes: [...model.attributes, 'requestedByUserId'],
    });
    expect(() => decode(spec)).toThrow(mismatch);
  });

  it('prevents authored commands from invoking the import grant or writing the imported model', () => {
    const spec = server.makeSystemSpec({ system });
    const respond =
      spec.services.users?.contractVersions.respondToInvitation?.[1];
    assert(respond);
    const decode = Schema.decodeUnknownSync(SystemSpecSchema);
    Object.assign(respond, {
      operations: [
        {
          operationName: 'command',
          family: 'service',
          destinationName: 'users',
          destinationVersion: 1,
          contractName: selectionCommandName('teamInvitations'),
          contractVersion: 1,
          payloadJsonSchema: {},
        },
      ],
    });
    expect(() => decode(spec)).toThrow(
      'Command operations cannot invoke a selection import',
    );
    Object.assign(respond, {
      operations: [
        {
          operationName: 'delete',
          model: { modelName: 'teamInvitation', version: 1 },
        },
      ],
    });
    expect(() => decode(spec)).toThrow('Imported selections are read-only');
  });
});
