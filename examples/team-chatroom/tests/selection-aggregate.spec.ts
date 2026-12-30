import { assert, describe, expect, it } from '@effect/vitest';
import { makeServiceSpec } from '@zerospin/core/declaration/makeReleaseSpecs';
import { makeResourceDbConfig } from '@zerospin/core/drizzle/make/makeDbConfig/makeDbConfig';
import { prepareReadQuery } from '@zerospin/core/models/make/makeQueryDbVersion';
import { compileReadQuery } from '@zerospin/core/models/reads/compileReadQuery';
import { readEnrolledSelection } from '@zerospin/core/models/reads/readActorSelection';
import { ReadQuerySchema } from '@zerospin/core/models/reads/ReadQuerySchema';
import { selectionCommandName } from '@zerospin/core/models/selectionInput';
import type { IAnyServiceRelease } from '@zerospin/core/service/types';
import { openHarnessDb } from '@zerospin/core/testing/systemHarness/openHarnessDb';
import * as sdk from '@zerospin/sdk';
import * as server from '@zerospin/sdk/server';
import { makeSystemHarness } from '@zerospin/sdk/testing';
import * as Effect from 'effect/Effect';
import * as Exit from 'effect/Exit';
import * as Schema from 'effect/Schema';

/* oxlint-disable eslint/no-restricted-imports -- Exercise the bundled invitation subscription. */
import { teamInvitationV1 } from '../src/zerospin/models/teamInvitationV1.ts';
import { system } from '../src/zerospin/system.ts';
/* oxlint-enable eslint/no-restricted-imports */

describe('Team invitation subscriptions', () => {
  it('pins Users to the opted-in Team publisher and its complete invitation model', () => {
    const team = system.aggregates.team.releases[2];
    const users = system.services.users.releases[1];
    expect(makeServiceSpec(users).subscriptions).toEqual({
      invitationPublisher: {
        aggregateName: 'team',
        aggregateVersion: 2,
        actorName: 'invitationPublisher',
        actorVersion: 1,
      },
    });
    expect(team.actors.invitationPublisher.subscribable).toBe(true);
    expect(team.actors.invitationPublisher.exposedModels.teamInvitation).toBe(
      teamInvitationV1,
    );
    expect(users.models).not.toHaveProperty('teamInvitation');
    expect(
      users.subscriptions.invitationPublisher.actor.exposedModels
        .teamInvitation,
    ).toBe(teamInvitationV1);
  });

  const aggregate = sdk.defineAggregate({ name: 'team' });
  const definition = sdk.defineModel({
    name: 'invitation',
    abbreviation: 'inv',
  });
  const invitation = sdk.makeModel({
    definition,
    version: 1,
    attributes: {
      email: sdk.primitives.text({ unique: true }),
      visible: sdk.primitives.boolean(),
      note: sdk.primitives.text(),
    },
    indexes: [],
  });
  const models = { invitation };
  const db = sdk.makeQueryDbVersion({ models });
  const directoryPublisherV1 = server.makeActor({
    definition: server.defineAggregateActor({ name: 'directoryPublisher' }),
    version: 1,
    db,
    subscribable: true,
    selections: {
      invitation: db.findMany(invitation, { where: { visible: { eq: true } } }),
    },
    exposedModels: models,
  });
  const usersService = sdk.defineService({ name: 'users' });
  const users = server.makeService({
    definition: usersService,
    version: 1,
    models: {},
    subscriptions: {
      directoryPublisher: {
        aggregate,
        version: 2,
        actor: directoryPublisherV1,
      },
    },
  });
  const command = selectionCommandName('directoryPublisher');
  const refresh = sdk.makeContract({
    definition: sdk.defineServiceContract('refresh'),
    version: 1,
    payload: {},
  });

  it.effect(
    'requires explicit opt-in for subscription and retained selection reads',
    () =>
      Effect.gen(function* () {
        const unpublished = server.makeActor({
          definition: server.defineAggregateActor({ name: 'unpublished' }),
          version: 1,
          db,
          exposedModels: models,
          selections: directoryPublisherV1.selections,
        });
        const team = server.makeAggregate({
          definition: aggregate,
          version: 2,
          models,
          actors: { unpublished },
        });
        expect(() =>
          server.makeService({
            definition: usersService,
            version: 1,
            models: {},
            subscriptions: {
              // @ts-expect-error An Aggregate Actor must opt in before a Service can subscribe.
              unpublished: { aggregate, version: 2, actor: unpublished },
            },
          }),
        ).toThrow(
          'Subscription unpublished requires subscribable: true on unpublished@1',
        );
        const refusal = yield* Effect.exit(
          readEnrolledSelection({
            db: yield* openHarnessDb(makeResourceDbConfig({ models })),
            release: team,
            selection: {
              aggregateId: 'red',
              actorName: 'unpublished',
              actorVersion: 1,
            },
          }),
        );
        expect(Exit.findErrorOption(refusal)).toMatchObject({
          value: { code: 'selection-binding-mismatch' },
        });
      }),
  );

  it.each([
    [
      'partial',
      sdk.makeLimitedModel({
        definition,
        version: 1,
        attributes: { email: invitation.attributes.email },
        indexes: [],
      }),
    ],
    [
      'substituted',
      sdk.makeModel({
        definition,
        version: 1,
        attributes: invitation.attributes,
        indexes: [],
      }),
    ],
  ] as const)(
    'rejects a publisher exposing a %s source model',
    (_, invitation) => {
      const publisher = server.makeActor({
        definition: server.defineAggregateActor({ name: 'publisher' }),
        version: 1,
        db,
        subscribable: true,
        exposedModels: { invitation },
        selections: directoryPublisherV1.selections,
      });
      const team = server.makeAggregate({
        definition: aggregate,
        version: 2,
        models,
        actors: { publisher },
      });
      expect(() =>
        server.makeSystem({
          name: 'chatroom',
          aggregates: { team: { releases: { 2: team } } },
        }),
      ).toThrow(
        'Actor publisher must expose the exact Aggregate model invitation',
      );
    },
  );

  it('reuses the Aggregate declaration without changing its source constraints', () => {
    expect(users.models).toEqual({});
    expect(
      users.subscriptions.directoryPublisher.actor.exposedModels.invitation,
    ).toBe(invitation);
    expect(invitation.attributes.email).toEqual(
      sdk.primitives.text({ unique: true }),
    );
    expect(makeServiceSpec(users).subscriptions).toEqual({
      directoryPublisher: {
        aggregateName: 'team',
        aggregateVersion: 2,
        actorName: 'directoryPublisher',
        actorVersion: 1,
      },
    });
  });

  it('keeps the generated subscription grant alongside authored System selections and grants', () => {
    const profile = sdk.makeLimitedModel({
      definition: { name: 'profile', abbreviation: 'pro' },
      version: 1,
      attributes: { email: invitation.attributes.email },
      indexes: [],
    });
    const models = { profile };
    const db = sdk.makeQueryDbVersion({ models });
    const system = server.makeActor({
      definition: server.defineServiceActor({ name: 'system' }),
      version: 3,
      db,
      selections: { profile: db.findMany(profile) },
      contracts: { refresh },
    });
    const first = server.makeService({
      definition: usersService,
      version: 1,
      models,
      subscriptions: {
        directoryPublisher: {
          aggregate,
          version: 2,
          actor: directoryPublisherV1,
        },
      },
      actors: { system },
    });
    const authored: IAnyServiceRelease = first;
    const upgraded: IAnyServiceRelease = server.upgradeService({
      branchFrom: first,
      version: 2,
    });
    expect(upgraded.actors.system).toBe(authored.actors.system);
    expect(upgraded.contracts).toEqual({});
    expect(authored.actors.system?.version).toBe(system.version);
    expect(authored.actors.system?.contracts.refresh).toBe(refresh);
    expect(authored.actors.system?.contracts[command]?.commandName).toBe(
      command,
    );
    const spec = makeServiceSpec(upgraded);
    expect(spec.trustedContracts).toEqual({});
    expect(spec.contracts).toEqual({ [command]: 1, refresh: 1 });
    expect(authored.actors.system?.capturedSelections.profile).toBe(
      system.capturedSelections.profile,
    );
    expect(authored.actors.system?.capturedSelections.invitation?.model).toBe(
      invitation,
    );
    expect(system.contracts).not.toHaveProperty(command);
    const restricted = sdk.makeQueryDbVersion({
      models: { invitation },
    });
    const filtered = server.makeActor({
      definition: server.defineServiceActor({ name: 'system' }),
      version: 1,
      db: restricted,
      selections: {
        invitation: restricted.findMany(invitation, { limit: 1 }),
      },
    });
    expect(() =>
      server.makeService({
        definition: usersService,
        version: 1,
        models: {},
        subscriptions: {
          directoryPublisher: {
            aggregate,
            version: 2,
            actor: directoryPublisherV1,
          },
        },
        actors: { system: filtered },
      }),
    ).toThrow('unrestricted System selection');
  });

  it('inherits the exact generated grant and removes it when rebuilding without the subscription', () => {
    const second = server.upgradeService({ branchFrom: users, version: 2 });
    const one: IAnyServiceRelease = users;
    const two: IAnyServiceRelease = second;
    const generated = one.actors.system?.contracts[command];
    assert(generated);
    expect(two.actors.system?.contracts[command]).toBe(generated);
    expect(two.actors.system).toBe(one.actors.system);
    const rebuilt = server.upgradeService({
      rebuildFrom: second,
      version: 3,
      subscriptions: { directoryPublisher: null },
    });
    expect(rebuilt.models).toEqual({});
    expect(rebuilt.contracts).toEqual({});
    expect(rebuilt.actors).toEqual({});
    expect(makeServiceSpec(rebuilt).contracts).toEqual({});
  });

  it('requires the Team as well as the invitation ID for a Users lookup', () => {
    const usersDb = sdk.makeQueryDbVersion(users);
    // This valid invitation ID is also the private key for Red's inv_offer.
    const id = 'inv_3:red:inv_offer';
    expect(() =>
      usersDb.findFirst(invitation, {
        where: { AND: [{ OR: [{ NOT: { id: { eq: id } } }] }] },
      }),
    ).toThrow('whereSource(model, { aggregateId, id })');
    const where = sdk.whereSource(invitation, { aggregateId: 'blue', id });
    const query = usersDb.findFirst(invitation, { where });
    const read = prepareReadQuery(query);
    const wire = Schema.decodeUnknownSync(ReadQuerySchema)(
      JSON.parse(JSON.stringify(read.request)),
    );
    expect(compileReadQuery({ ...users, query: wire }).builtQuery).toEqual(
      read.builtQuery,
    );

    const unqualified = prepareReadQuery(
      db.findFirst(invitation, {
        where: { id: { eq: id } },
      }),
    );
    expect(() =>
      compileReadQuery({ ...users, query: unqualified.request }),
    ).toThrow(
      'Read model invitation does not match the owner Aggregate source',
    );

    // The caller can still replace a nested filter before the live read.
    where.id = { eq: id };
    expect(() => prepareReadQuery(query)).toThrow(
      'whereSource(model, { aggregateId, id })',
    );
  });

  it('checks captured Actor filters against each consuming Service, including inherited selections', () => {
    const id = 'inv_3:red:inv_offer';
    const qualified = sdk.whereSource(invitation, { aggregateId: 'blue', id });
    const where: typeof qualified = { id: { eq: id } };
    const definition = server.defineServiceActor({ name: 'search' });
    const search = server.makeActor({
      definition,
      version: 1,
      db,
      exposedModels: { invitation },
      selections: {
        invitation: db.findMany(invitation, { where: { OR: [where] } }),
      },
    });
    where.id = qualified.id;
    const subscriptions = {
      directoryPublisher: {
        aggregate,
        version: 2,
        actor: directoryPublisherV1,
      },
    };
    const inherited = server.upgradeActor({ from: search });
    expect(inherited.capturedSelections.invitation).toBe(
      search.capturedSelections.invitation,
    );
    for (const actor of [search, inherited]) {
      expect(() =>
        server.makeService({
          definition: usersService,
          version: 1,
          models: {},
          subscriptions,
          actors: { search: actor },
        }),
      ).toThrow('Filter invitation by ID using whereSource');
    }
    const scoped = server.makeActor({
      definition,
      version: 1,
      db,
      exposedModels: { invitation },
      selections: { invitation: db.findMany(invitation, { where: qualified }) },
    });
    qualified.id = { eq: id };
    const release = server.makeService({
      definition: usersService,
      version: 1,
      models: {},
      subscriptions,
      actors: { search: scoped },
    });
    expect(
      release.actors.search.capturedSelections.invitation.query.bindings,
    ).toContainEqual({
      type: 'literal',
      value: 'inv_4:blue:inv_3:red:inv_offer',
    });
  });

  it('allows source fields named aggregateId and resourceId', () => {
    for (const name of ['aggregateId', 'resourceId']) {
      const model = sdk.makeModel({
        definition,
        version: 1,
        attributes: { [name]: sdk.primitives.text() },
        indexes: [],
      });
      const db = sdk.makeQueryDbVersion({ models: { invitation: model } });
      const publisher = server.makeActor({
        definition: server.defineAggregateActor({ name: 'publisher' }),
        version: 1,
        db,
        subscribable: true,
        exposedModels: { invitation: model },
        selections: { invitation: db.findMany(model) },
      });
      const release = server.makeService({
        definition: usersService,
        version: 1,
        models: {},
        subscriptions: {
          publisher: { aggregate, version: 2, actor: publisher },
        },
      });
      expect(sdk.makeQueryDbVersion(release).models.invitation).toBe(model);
    }
  });

  it('rejects ownership and command name collisions', () => {
    expect(() =>
      server.makeService({
        definition: usersService,
        version: 1,
        subscriptions: {
          directoryPublisher: {
            aggregate,
            version: 2,
            actor: directoryPublisherV1,
          },
        },
        models,
      }),
    ).toThrow('cannot be owned');
    const collision = sdk.makeContract({
      definition: sdk.defineServiceContract(command),
      version: 1,
      payload: {},
    });
    expect(() =>
      server.makeService({
        definition: usersService,
        version: 1,
        models: {},
        subscriptions: {
          directoryPublisher: {
            aggregate,
            version: 2,
            actor: directoryPublisherV1,
          },
        },
        contracts: { [command]: collision },
      }),
    ).toThrow('reserves command');
    const extension = server.makeServiceContractExtension(collision, {
      models: {},
      operations: {},
      program: () => Effect.void,
    });
    expect(() =>
      server.makeService({
        definition: usersService,
        version: 1,
        models: {},
        subscriptions: {
          directoryPublisher: {
            aggregate,
            version: 2,
            actor: directoryPublisherV1,
          },
        },
        extensions: { [command]: extension },
      }),
    ).toThrow('reserves command');
  });

  it('rejects authored operations and extensions on the original model', () => {
    const operations = { write: invitation.operations.create };
    const write = sdk.makeContract({
      definition: sdk.defineServiceContract('write'),
      version: 1,
      payload: {},
      operations,
    });
    expect(() =>
      server.makeService({
        definition: usersService,
        version: 1,
        models: {},
        subscriptions: {
          directoryPublisher: {
            aggregate,
            version: 2,
            actor: directoryPublisherV1,
          },
        },
        contracts: { write },
      }),
    ).toThrow('read-only');
    const extension = server.makeServiceContractExtension(refresh, {
      models: {},
      operations,
      program: () => Effect.void,
    });
    expect(() =>
      server.makeService({
        definition: usersService,
        version: 1,
        models: {},
        subscriptions: {
          directoryPublisher: {
            aggregate,
            version: 2,
            actor: directoryPublisherV1,
          },
        },
        contracts: { refresh },
        extensions: { refresh: extension },
      }),
    ).toThrow('read-only');
  });

  it.effect(
    'isolates updates and retractions of equal invitation IDs in Users and Search',
    () =>
      Effect.gen(function* () {
        const save = sdk.makeContract({
          definition: sdk.defineAggregateContract('save'),
          version: 1,
          payload: {
            invitationId: sdk.primitives.id({ abbreviation: 'inv' }),
            email: invitation.attributes.email,
            visible: invitation.attributes.visible,
            note: invitation.attributes.note,
          },
          models: { invitation: { model: invitation, fields: [] } },
          operations: {
            create: invitation.operations.create,
            update: invitation.operations.update,
          },
          program: Effect.fn('save')(function* ({ db, payload, operations }) {
            const { invitationId: resourceId, ...attributes } = payload;
            const current = yield* db.findFirst(invitation, {
              where: { id: { eq: resourceId } },
            });
            if (current) yield* operations.update({ resourceId, attributes });
            else yield* operations.create({ resourceId, attributes });
          }),
        });
        const systemActor = server.makeActor({
          definition: server.defineAggregateActor({ name: 'system' }),
          version: 1,
          db,
          selections: { invitation: db.findMany(invitation) },
          contracts: { save },
        });
        const team = server.makeAggregate({
          definition: aggregate,
          version: 2,
          models,
          actors: {
            system: systemActor,
            directoryPublisher: directoryPublisherV1,
          },
        });
        const search = server.makeService({
          definition: sdk.defineService({ name: 'search' }),
          version: 1,
          models: {},
          subscriptions: {
            directoryPublisher: {
              aggregate,
              version: 2,
              actor: directoryPublisherV1,
            },
          },
        });
        const system = server.makeSystem({
          name: 'chatroom',
          aggregates: { team: { releases: { 2: team } } },
          services: {
            users: { releases: { 1: users } },
            search: { releases: { 1: search } },
          },
        });
        const harness = yield* makeSystemHarness({ system });
        const usersDb = sdk.makeQueryDbVersion(users);
        const query = usersDb.findMany(invitation);
        const invitationId = 'inv_offer';
        const blue = 'red:blue';
        const blueOffer = {
          aggregateId: blue,
          resource: { id: invitationId, email: 'alice@example.org' },
        };
        const rows = [
          ['cmd_blue', blue, true, 'alice@example.org'],
          ['cmd_hidden', 'red', false, 'alice@example.org'],
          ['cmd_enter', 'red', true, 'alice@example.org'],
          ['cmd_update', 'red', true, 'bob@example.org'],
          ['cmd_leave', 'red', false, 'bob@example.org'],
          ['cmd_enter_again', 'red', true, 'bob@example.org'],
        ] as const;
        for (const [id, aggregateId, visible, email] of rows) {
          yield* harness.push({
            id,
            kind: 'actor',
            actorName: 'system',
            actorVersion: 1,
            origin: 'system',
            aggregateName: 'team',
            aggregateVersion: 2,
            aggregateId,
            commandName: 'save',
            contractVersion: 1,
            payload: { invitationId, visible, email, note: 'welcome' },
          });
          yield* harness.flush();
          const offers = yield* harness.systemApi.executeServiceQuery({
            serviceName: 'users',
            serviceVersion: 1,
            query,
          });
          const indexed = yield* harness.systemApi.executeServiceQuery({
            serviceName: 'search',
            serviceVersion: 1,
            query,
          });
          expect(indexed, id).toEqual(offers);
          if (aggregateId === blue || !visible) {
            expect(offers, id).toMatchObject([blueOffer]);
            continue;
          }
          expect(offers, id).toHaveLength(2);
          expect(
            offers.find(row => row.aggregateId === blue),
            id,
          ).toMatchObject(blueOffer);
          const red = yield* harness.systemApi.executeServiceQuery({
            serviceName: 'users',
            serviceVersion: 1,
            query: usersDb.findFirst(invitation, {
              where: sdk.whereSource(invitation, {
                aggregateId,
                id: invitationId,
              }),
            }),
          });
          expect(red, id).toMatchObject({
            aggregateId,
            resource: {
              id: invitationId,
              modelName: 'invitation',
              version: 1,
              email,
              note: 'welcome',
              visible,
            },
          });
        }
      }),
  );
});
