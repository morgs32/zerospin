import { assert, describe, expect, it } from '@effect/vitest';
import { makeServiceSessionDefinition } from '@zerospin/browser';
import {
  constructAggregateActor,
  constructServiceActor,
} from '@zerospin/core/actor/constructActor';
import { makeReleaseSpec } from '@zerospin/core/declaration/makeReleaseSpec';
import { ReleaseSpecSchema } from '@zerospin/core/declaration/ReleaseSpecSchemas';
import { makeServiceSessionLock } from '@zerospin/core/serviceSession/make/makeServiceSessionLock';
import { getReleaseDependencies } from '@zerospin/core/system/getReleaseDependencies';
import {
  getAggregateSelectionSubscriptions,
  validateAggregateSelectionBinding,
} from '@zerospin/core/system/selectionSubscriptions';
import { System } from '@zerospin/core/system/System';
import { SystemSpecSchema } from '@zerospin/core/system/SystemSpecSchema';
import * as sdk from '@zerospin/sdk';
import * as server from '@zerospin/sdk/server';
import { validateServiceSessionLock } from '@zerospin/system-worker/ServiceAccessApi/authorize/authorizeServiceSession/validateServiceSessionLock/validateServiceSessionLock';
import * as Effect from 'effect/Effect';
import * as Exit from 'effect/Exit';
import * as Schema from 'effect/Schema';

/* oxlint-disable eslint/no-restricted-imports -- Exercise the Team’s own selection and grants. */
import { adminV1 } from '../src/zerospin/actors/adminV1.ts';
import { invitationPublisherV1 } from '../src/zerospin/actors/invitationPublisherV1.ts';
import {
  teamInvitation,
  teamInvitationV1,
} from '../src/zerospin/models/teamInvitationV1.ts';
import { system } from '../src/zerospin/system.ts';
import { team } from '../src/zerospin/team.ts';
import { teamV2 } from '../src/zerospin/teamV2.ts';
import { users } from '../src/zerospin/users.ts';
import { usersSession } from '../src/zerospin/usersSession.ts';
import { usersV1 } from '../src/zerospin/usersV1.ts';
/* oxlint-enable eslint/no-restricted-imports */

import { directoryPublisherV1 } from './selection/directoryPublisherV1.ts';
import { directoryTeamV2 } from './selection/directoryTeamV2.ts';
import { invitationSearchV1 } from './selection/invitationSearchV1.ts';
import { teamV3 } from './selection/teamV3.ts';

it('inherits local Member authorization when replacing its evaluation hook', () => {
  const previous = teamV2.actors.member;
  const onEvaluatedCommand = () => Effect.void;
  const next = server.upgradeActor({ from: previous, onEvaluatedCommand });
  expect(next.authorize).toBe(previous.authorize);
  expect(next.onEvaluatedCommand).toBe(onEvaluatedCommand);
});

describe('Team invitation subscription', () => {
  const { name, version, db, selections, exposedModels } =
    invitationPublisherV1;
  const declaration = { version, db, selections, exposedModels };
  const key = {
    systemId: 'sys_chatroom',
    aggregateName: 'team',
    aggregateVersion: 2,
    aggregateId: 'acme',
    serviceName: 'users',
    serviceVersion: 1,
  };

  it('shares a publisher across independent consumers without pinning either on the Actor', () => {
    const next = server.upgradeActor({ from: invitationPublisherV1 });
    expect(next.exposedModels.teamInvitation).toBe(teamInvitationV1);
    expect(next.subscribable).toBe(true);
    expect(next).not.toHaveProperty('authentication');
    expect(next).not.toHaveProperty('initialize');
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
        namespace: 'invitationPublisher',
      })),
    );
  });

  it.effect(
    'requires the Users Session to preserve the Team source of each invitation',
    () =>
      Effect.gen(function* () {
        const lock = makeServiceSessionLock(usersSession);
        const { serviceName, serviceVersion, sessionName } = lock;
        const address = { serviceName, serviceVersion, sessionName };
        expect(usersSession.models.teamInvitation).toBe(teamInvitationV1);
        const { aggregateModels, ...unqualified } = lock;
        expect(aggregateModels).toEqual(['teamInvitation']);
        yield* validateServiceSessionLock({
          ...address,
          serviceSessionLock: lock,
        });
        const refused = yield* Effect.exit(
          validateServiceSessionLock({
            ...address,
            serviceSessionLock: unqualified,
          }),
        );
        expect(Exit.findErrorOption(refused)).toMatchObject({
          value: {
            code: 'service-session-lock-unsupported',
            extra: { definitionPath: 'lock.aggregateModels' },
          },
        });
      }).pipe(Effect.provideService(System, system)),
  );

  it('refuses duplicate ownership and writes to selected Team invitations in a Session', () => {
    expect(() =>
      makeServiceSessionDefinition({
        systemName: system.name,
        serviceName: 'users',
        serviceVersion: 1,
        sessionName: 'users',
        actorName: 'account',
        actorVersion: 1,
        identity: usersSession.identity,
        aggregateModels: { teamInvitation: teamInvitationV1 },
        models: { teamInvitation: teamInvitationV1 },
      }),
    ).toThrow('Duplicate Session model teamInvitation');
    const remove = sdk.makeContract({
      definition: sdk.defineServiceContract('remove'),
      version: 1,
      payload: { invitationId: sdk.modelId({ model: teamInvitation }) },
      operations: { erase: teamInvitationV1.operations.delete },
      program: ({ payload, operations }) =>
        operations.erase({ resourceId: payload.invitationId }),
    });
    expect(() =>
      makeServiceSessionDefinition({
        systemName: system.name,
        serviceName: 'users',
        serviceVersion: 1,
        sessionName: 'users',
        actorName: 'account',
        actorVersion: 1,
        identity: usersSession.identity,
        aggregateModels: { teamInvitation: teamInvitationV1 },
        models: {},
        // @ts-expect-error Session operations require an owned model.
        contracts: { remove },
      }),
    ).toThrow('Subscribed model teamInvitation is read-only');
  });

  it('keeps selection Actors and private contracts out of the direct and credential APIs', () => {
    const url = 'https://example.org';
    const direct = server.makeSystemApi({ url, secretKey: 'test' });
    const credential = server.makeActorApi({ url });
    for (const api of [direct, credential]) {
      const actors = api.getAggregateApi(teamV2, 'red').actors;
      expect(actors).toHaveProperty('admin');
      // @ts-expect-error The selection Actor is absent from both APIs.
      expect(actors.invitationPublisher).toBeUndefined();
    }
    const service = direct.getServiceApi(usersV1);
    for (const commandName of [
      'startSubscription',
      'applySubscriptionDelta',
      'endSubscription',
    ]) {
      expect(service).not.toHaveProperty(commandName);
    }
    expect(service.actors).not.toHaveProperty('system');
    expect(credential.getServiceApi(usersV1).actors).not.toHaveProperty(
      'system',
    );
  });

  it.each([
    ['authentication', { authentication: adminV1.authentication }],
    ['authorization', { authorize: adminV1.authorize }],
    ['aggregateApis', { aggregateApis: { team: teamV2 } }],
    ['a command guard', { guards: { inviteMember: () => Effect.void } }],
    [
      'an initializer',
      {
        initialize: {
          command: adminV1.contracts.inviteMember,
          payload: () => Effect.void,
        },
      },
    ],
    ['grants', { contracts: adminV1.contracts }],
  ] as const)('refuses a publisher with %s', (_, fields) => {
    expect(() =>
      constructAggregateActor(name, {
        ...declaration,
        subscribable: true,
        ...fields,
      }),
    ).toThrow('Subscription requires a read-only Actor');
  });

  it('rejects the reserved System name for both Actor families', () => {
    expect(() => constructAggregateActor('system', declaration)).toThrow(
      /system/iu,
    );
    expect(() => constructServiceActor('system', declaration)).toThrow(
      /system/iu,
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

  it('keeps every Team invitation attribute on the portable release', () => {
    const spec = makeReleaseSpec(teamV2);
    const actor = spec.actors[name];
    assert(actor?.exposedModels);
    expect(Schema.is(ReleaseSpecSchema)(spec)).toBe(true);
    expect(actor).toMatchObject({
      exposedModels: {
        teamInvitation: {
          attributes: Object.keys(teamInvitationV1.attributes).sort(),
        },
      },
    });
    for (const invalid of [
      { initialize: { commandName: 'inviteMember', contractVersion: 1 } },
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

  it('binds the complete directory through a single subscription and grant', () => {
    const aggregates = { team: { releases: { 2: directoryTeamV2 } } };
    const complete = server.makeService({
      definition: users,
      version: 1,
      models: {},
      subscriptions: {
        directoryPublisher: {
          aggregate: team,
          version: 2,
          actor: directoryPublisherV1,
        },
      },
    });
    expect(complete.models).toEqual({});
    expect(
      Object.keys(
        complete.subscriptions.directoryPublisher.actor.exposedModels,
      ).sort(),
    ).toEqual(['membership', 'teamInvitation']);
    const spec = server.makeSystemSpec({
      system: server.makeSystem({
        name: 'chatroom',
        aggregates,
        services: { users: { releases: { 1: complete } } },
      }),
    });
    expect(Schema.is(SystemSpecSchema)(spec)).toBe(true);
    expect(getAggregateSelectionSubscriptions(spec, key)).toHaveLength(1);
    expect(spec.services.users?.releases[1]?.contracts).toEqual({});
    expect(
      getReleaseDependencies(spec, {
        serviceName: 'users',
        serviceVersion: 1,
      }),
    ).toEqual([
      {
        caller: 'directoryPublisher',
        binding: 'subscription',
        release: { aggregateName: 'team', aggregateVersion: 2 },
      },
    ]);
    expect(
      getReleaseDependencies(spec, {
        aggregateName: 'team',
        aggregateVersion: 2,
      }),
    ).toEqual([]);
    const models = spec.services.users?.releases[1]?.models;
    assert(models);
    Reflect.deleteProperty(models, 'membership');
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
      'Service subscription invitationPublisher requires the exact registered Aggregate team@2',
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
      const inherited = releases?.[2]?.subscriptions?.invitationPublisher;
      assert(inherited);
      expect(inherited).toEqual(
        releases?.[1]?.subscriptions?.invitationPublisher,
      );
      const decode = Schema.decodeUnknownSync(SystemSpecSchema);
      expect(() => decode(spec)).not.toThrow();
      expect(
        getAggregateSelectionSubscriptions(spec, key).map(
          item => item.serviceVersion,
        ),
      ).toEqual([1]);
      Object.assign(inherited, { aggregateVersion: 1 });
      expect(() => decode(spec)).toThrow(
        'Service subscription invitationPublisher must match its exact Aggregate Actor',
      );
    },
  );

  it('leaves a new Team release unsubscribed until a consumer pins it', () => {
    const spec = server.makeSystemSpec({
      system: server.makeSystem({
        ...system,
        aggregates: {
          ...system.aggregates,
          team: {
            ...system.aggregates.team,
            releases: { ...system.aggregates.team.releases, 3: teamV3 },
          },
        },
      }),
    });
    expect(Schema.is(SystemSpecSchema)(spec)).toBe(true);
    expect(
      getAggregateSelectionSubscriptions(spec, { ...key, aggregateVersion: 3 }),
    ).toEqual([]);
  });

  it('rejects an alias in the portable subscription map', () => {
    const spec = makeReleaseSpec(usersV1);
    assert('service' in spec);
    const pin = spec.service.subscriptions?.invitationPublisher;
    assert(pin);
    expect(() =>
      Schema.decodeUnknownSync(ReleaseSpecSchema)({
        ...spec,
        service: { ...spec.service, subscriptions: { offers: pin } },
      }),
    ).toThrow('Subscription key offers must match Actor invitationPublisher');
  });

  it('rejects a portable Service pin or model that differs from the Actor selection', () => {
    const spec = server.makeSystemSpec({ system });
    const service = spec.services.users;
    const subscription =
      service?.releases[1]?.subscriptions?.invitationPublisher;
    const model = service?.modelVersions.teamInvitation?.[1];
    assert(subscription && model);
    const decode = Schema.decodeUnknownSync(SystemSpecSchema);
    expect(() => decode(spec)).not.toThrow();
    const mismatch =
      'Service subscription invitationPublisher must match its exact Aggregate Actor';
    Object.assign(subscription, { actorVersion: 2 });
    expect(() => decode(spec)).toThrow(mismatch);
    Object.assign(subscription, { actorVersion: 1 });
    Object.assign(model, {
      attributes: [...model.attributes, 'undeclared'],
    });
    expect(() => decode(spec)).toThrow(mismatch);
  });

  it('prevents authored commands from invoking a subscription grant or writing its models', () => {
    const spec = server.makeSystemSpec({ system });
    const refresh =
      spec.services.users?.contractVersions.refreshInvitations?.[1];
    assert(refresh);
    const decode = Schema.decodeUnknownSync(SystemSpecSchema);
    const commandOperations = refresh.commandOperations;
    Object.assign(refresh, {
      commandOperations: {
        invokeSubscription: {
          operationName: 'command',
          family: 'service',
          destinationName: 'users',
          destinationVersion: 1,
          contractName: 'startSubscription',
          contractVersion: 1,
          payloadJsonSchema: {},
        },
      },
    });
    expect(() => decode(spec)).toThrow(
      'Command operations cannot invoke a subscription',
    );
    Object.assign(refresh, {
      commandOperations,
      operations: [
        {
          operationName: 'delete',
          model: { modelName: 'teamInvitation', version: 1 },
        },
      ],
    });
    expect(() => decode(spec)).toThrow('Subscribed models are read-only');
  });
});
