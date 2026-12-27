import { assert, describe, expect, it } from '@effect/vitest';
import {
  constructAggregateActor,
  constructServiceActor,
} from '@zerospin/core/actor/constructActor';
import { makeReleaseSpec } from '@zerospin/core/declaration/makeReleaseSpec';
import { ReleaseSpecSchema } from '@zerospin/core/declaration/ReleaseSpecSchemas';
import { selectionCommandName } from '@zerospin/core/models/importAggregateSelection';
import { SystemSpecSchema } from '@zerospin/core/system/SystemSpecSchema';
import * as sdk from '@zerospin/sdk';
import * as server from '@zerospin/sdk/server';
import * as Schema from 'effect/Schema';

/* oxlint-disable eslint/no-restricted-imports -- Exercise the Team’s own publication and grants. */
import { adminV1 } from '../src/zerospin/actors/adminV1.ts';
import { invitationDirectoryV1 } from '../src/zerospin/actors/invitationDirectoryV1.ts';
import { publishedInvitationV1 } from '../src/zerospin/models/publishedInvitationV1.ts';
import { system } from '../src/zerospin/system.ts';
import { teamV2 } from '../src/zerospin/teamV2.ts';
import { users } from '../src/zerospin/users.ts';
import { usersV1 } from '../src/zerospin/usersV1.ts';
/* oxlint-enable eslint/no-restricted-imports */

describe('Team invitation publication', () => {
  const { name, version, db, selections, publishTo } = invitationDirectoryV1;
  const publication = { version, db, selections, publishTo };

  it('preserves the pinned Service and limited projection through Actor upgrades', () => {
    const next = server.upgradeActor({ from: invitationDirectoryV1 });
    expect(next.publishTo.service).toBe(users);
    expect(next.publishTo.version).toBe(1);
    expect(next.publishTo.exposedModels.teamInvitation).toBe(
      publishedInvitationV1,
    );
    expect(next).not.toHaveProperty('authentication');
    expect(next).not.toHaveProperty('session');
    expect(next.contracts).toEqual({});
    const repinned = server.upgradeActor({
      from: next,
      publishTo: { ...publishTo, version: 2 },
    });
    expect(repinned.publishTo.version).toBe(2);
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
      selectionCommandName('teamInvitation'),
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
      constructAggregateActor(name, { ...publication, ...fields }),
    ).toThrow('Publication requires a read-only Aggregate Actor');
  });

  it('refuses publications from System and Service Actors', () => {
    expect(() => constructAggregateActor('system', publication)).toThrow(
      'Publication requires a read-only Aggregate Actor',
    );
    expect(() => constructServiceActor(name, publication)).toThrow(/publishTo/);
  });

  it('keeps the portable release limited to the published invitation fields', () => {
    const spec = makeReleaseSpec(teamV2);
    const actor = spec.actors[name];
    assert(actor?.publishTo);
    expect(Schema.is(ReleaseSpecSchema)(spec)).toBe(true);
    expect(actor.publishTo).toMatchObject({
      serviceName: 'users',
      serviceVersion: 1,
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
      { publishTo: { ...actor.publishTo, exposedModels: {} } },
    ]) {
      expect(
        Schema.is(ReleaseSpecSchema)({
          ...spec,
          actors: { ...spec.actors, [name]: { ...actor, ...invalid } },
        }),
      ).toBe(false);
    }
  });

  it('requires the exact Service declaration and a matching import in each direction', () => {
    const sameName = server.makeService({
      definition: sdk.defineService({ name: 'users' }),
      version: 1,
      models: {},
    });
    expect(() =>
      server.makeSystem({
        ...system,
        services: { users: { releases: { 1: sameName } } },
      }),
    ).toThrow('requires the exact registered Service users@1');
    const withoutImport = server.makeService({
      definition: users,
      version: 1,
      models: {},
    });
    expect(() =>
      server.makeSystem({
        ...system,
        services: { users: { releases: { 1: withoutImport } } },
      }),
    ).toThrow('must import the exact team@2.invitationDirectory@1 selection');
    expect(() => server.makeSystem({ ...system, aggregates: {} })).toThrow(
      'import teamInvitation requires a matching Aggregate publication',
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
      Object.assign(inherited, { aggregateVersion: 1 });
      expect(() => decode(spec)).toThrow(
        'Service import teamInvitation requires a matching Aggregate publication',
      );
    },
  );

  it('rejects another Team release publishing to the same pinned Users import', () => {
    const teamV3 = server.upgradeAggregate({ branchFrom: teamV2, version: 3 });
    expect(() =>
      server.makeSystem({
        ...system,
        aggregates: {
          ...system.aggregates,
          team: { releases: { ...system.aggregates.team.releases, 3: teamV3 } },
        },
      }),
    ).toThrow('must import the exact team@3.invitationDirectory@1 selection');
    const spec = server.makeSystemSpec({ system });
    const releases = spec.aggregates.team?.releases;
    assert(releases);
    const next = makeReleaseSpec(teamV3);
    assert('aggregate' in next);
    Object.assign(releases, { 3: next.aggregate });
    expect(() => Schema.decodeUnknownSync(SystemSpecSchema)(spec)).toThrow(
      'Service import teamInvitation must match its exact Aggregate publication',
    );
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
          contractName: selectionCommandName('teamInvitation'),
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
