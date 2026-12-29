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
import * as server from '@zerospin/sdk/server';
import * as Effect from 'effect/Effect';
import * as Exit from 'effect/Exit';
import * as Schema from 'effect/Schema';

/* oxlint-disable eslint/no-restricted-imports -- Exercise the Team’s own selection and grants. */
import { adminV1 } from '../src/zerospin/actors/adminV1.ts';
import { invitationDirectoryV1 } from '../src/zerospin/actors/invitationDirectoryV1.ts';
import { invitationDirectoryModels } from '../src/zerospin/models/invitationDirectoryModels.ts';
import { system } from '../src/zerospin/system.ts';
import { team } from '../src/zerospin/team.ts';
import { teamV2 } from '../src/zerospin/teamV2.ts';
import { users } from '../src/zerospin/users.ts';
import { usersV1 } from '../src/zerospin/usersV1.ts';
/* oxlint-enable eslint/no-restricted-imports */

import { directoryTeamV2 } from './selection/directoryTeamV2.ts';
import { directory } from './selection/directoryV1.ts';
import { invitationSearchV1 } from './selection/invitationSearchV1.ts';

describe('Team invitation subscription', () => {
  const { name, version, db, selections, exposedModels } =
    invitationDirectoryV1;
  const declaration = { version, db, selections, exposedModels };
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
    expect(next.exposedModels.teamInvitation).toBe(
      invitationDirectoryModels.teamInvitation,
    );
    expect(next).not.toHaveProperty('authentication');
    expect(next).not.toHaveProperty('session');
    expect(next.contracts).toEqual({});
    const spec = server.makeSystemSpec({
      system: server.makeSystem({
        ...system,
        services: {
          ...system.services,
          search: { releases: { 1: invitationSearchV1 } },
        },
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

  it('keeps selection Actors and generated grants out of the direct and credential APIs', () => {
    const url = 'https://example.org';
    const direct = server.makeSystemApi({ url, secretKey: 'test' });
    const credential = server.makeActorApi({ url });
    for (const api of [direct, credential]) {
      const actors = api.getAggregateApi(teamV2, 'red').actors;
      expect(actors).toHaveProperty('admin');
      // @ts-expect-error The selection Actor is absent from both APIs.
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
    ['aggregateApis', { aggregateApis: { team: teamV2 } }],
    ['a command guard', { guards: { inviteMember: () => Effect.void } }],
    ['Session', { session: adminV1.session }],
    ['grants', { contracts: adminV1.contracts }],
    ['deprecated grants', { deprecated: { contracts: adminV1.contracts } }],
  ] as const)('refuses an unauthenticated selection with %s', (_, fields) => {
    expect(() =>
      constructAggregateActor(name, { ...declaration, ...fields }),
    ).toThrow('Subscription requires a read-only Actor');
  });

  it('refuses exposed models on both System Actors', () => {
    expect(() => constructAggregateActor('system', declaration)).toThrow(
      'Subscription requires a read-only Actor',
    );
    expect(() => constructServiceActor('system', declaration)).toThrow(
      'Subscription requires a read-only Actor',
    );
  });

  it('rejects portable identity bindings on a background selection', () => {
    const spec = makeReleaseSpec(teamV2);
    const actor = spec.actors[name];
    assert(actor);
    expect(() =>
      Schema.decodeUnknownSync(ReleaseSpecSchema)({
        ...spec,
        actors: {
          ...spec.actors,
          [name]: { ...actor, identityBindings: adminV1.identityBindings },
        },
      }),
    ).toThrow('Subscription requires a read-only Actor');
  });

  it('keeps the portable release limited to the exposed invitation fields', () => {
    const spec = makeReleaseSpec(teamV2);
    const actor = spec.actors[name];
    assert(actor?.exposedModels);
    expect(Schema.is(ReleaseSpecSchema)(spec)).toBe(true);
    expect(actor).toMatchObject({
      exposedModels: {
        teamInvitation: {
          attributes: Object.keys(
            invitationDirectoryModels.teamInvitation.attributes,
          ).sort(),
        },
      },
    });
    for (const invalid of [
      { session: { initialize: false } },
      { contracts: { inviteMember: 1 } },
      { selections: {} },
      { exposedModels: {} },
    ]) {
      expect(
        Schema.is(ReleaseSpecSchema)({
          ...spec,
          actors: { ...spec.actors, [name]: { ...actor, ...invalid } },
        }),
      ).toBe(false);
    }
  });

  it('binds the complete directory through a single namespace and grant', () => {
    const aggregates = { team: { releases: { 2: directoryTeamV2 } } };
    const complete = server.makeService({
      definition: users,
      version: 1,
      models: {},
      subscriptions: {
        offers: { aggregate: team, version: 2, actor: directory },
      },
    });
    expect(Object.keys(complete.subscriptions.offers).sort()).toEqual([
      'membership',
      'teamInvitation',
    ]);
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
    const models = spec.services.users?.releases[1]?.models;
    assert(models);
    Reflect.deleteProperty(models, 'offers_membership');
    expect(Schema.is(SystemSpecSchema)(spec)).toBe(false);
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
      const refused = yield* Effect.exit(
        validateAggregateSelectionBinding({
          spec,
          key,
          binding: { ...binding, ...patch },
        }),
      );
      const code =
        'modelName' in patch
          ? 'selection-binding-invalid'
          : 'selection-binding-mismatch';
      expect(Exit.findErrorOption(refused)).toMatchObject({ value: { code } });
    }),
  );

  it('refuses a consumer without its registered Aggregate source', () => {
    // @ts-expect-error Users requires its registered Team Aggregate.
    expect(() => server.makeSystem({ ...system, aggregates: {} })).toThrow(
      'Service subscription teamInvitations requires the exact registered Aggregate team@2',
    );
  });

  it.each([
    ['branch', { branchFrom: usersV1 }],
    ['rebuild', { rebuildFrom: usersV1 }],
  ] as const)(
    'allows a Users %s to replay its inherited Team subscription',
    (_, predecessor) => {
      const usersV2 = server.upgradeService({ ...predecessor, version: 2 });
      const upgraded = server.makeSystem({
        ...system,
        services: { users: { releases: { 1: usersV1, 2: usersV2 } } },
      });
      const spec = server.makeSystemSpec({ system: upgraded });
      const releases = spec.services.users?.releases;
      const inherited = releases?.[2]?.subscriptions?.teamInvitations;
      assert(inherited);
      expect(inherited).toEqual(releases?.[1]?.subscriptions?.teamInvitations);
      const decode = Schema.decodeUnknownSync(SystemSpecSchema);
      expect(() => decode(spec)).not.toThrow();
      expect(
        getAggregateSelectionSubscriptions(spec, key).map(
          item => item.serviceVersion,
        ),
      ).toEqual([1]);
      Object.assign(inherited, { aggregateVersion: 1 });
      expect(() => decode(spec)).toThrow(
        'Service subscription teamInvitations must match its exact Aggregate Actor',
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

  it('rejects a portable Service pin or model that differs from the Actor selection', () => {
    const spec = server.makeSystemSpec({ system });
    const service = spec.services.users;
    const subscription = service?.releases[1]?.subscriptions?.teamInvitations;
    const model = service?.modelVersions.teamInvitations_teamInvitation?.[1];
    assert(subscription && model);
    const decode = Schema.decodeUnknownSync(SystemSpecSchema);
    expect(() => decode(spec)).not.toThrow();
    const mismatch =
      'Service subscription teamInvitations must match its exact Aggregate Actor';
    Object.assign(subscription, { actorVersion: 2 });
    expect(() => decode(spec)).toThrow(mismatch);
    Object.assign(subscription, { actorVersion: 1 });
    Object.assign(model, {
      attributes: [...model.attributes, 'requestedByUserId'],
    });
    expect(() => decode(spec)).toThrow(mismatch);
  });

  it('prevents authored commands from invoking a subscription grant or writing its models', () => {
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
      'Command operations cannot invoke a subscription',
    );
    Object.assign(respond, {
      operations: [
        {
          operationName: 'delete',
          model: { modelName: 'teamInvitations_teamInvitation', version: 1 },
        },
      ],
    });
    expect(() => decode(spec)).toThrow('Subscribed models are read-only');
  });
});
