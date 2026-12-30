import { assert, describe, expect, it } from '@effect/vitest';
import { modelOperationDefinitions } from '@zerospin/core/contracts/modelOperationDefinitions';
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
      teamInvitations: {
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
    expect(
      users.subscriptions.teamInvitations.teamInvitation.attributes,
    ).toEqual(teamInvitationV1.attributes);
    expect(
      () => users.subscriptions.teamInvitations.teamInvitation.operations,
    ).toThrow('read-only');
  });

  const aggregate = sdk.defineAggregate({ name: 'team' });
  const definition = sdk.defineModel({
    name: 'invitation',
    abbreviation: 'inv',
  });
  const local = sdk.makeModel({
    definition,
    version: 1,
    attributes: {
      email: sdk.primitives.text({ unique: true }),
      visible: sdk.primitives.boolean(),
      note: sdk.primitives.text(),
    },
    indexes: [],
  });
  const models = { invitation: local };
  const db = sdk.makeQueryDbVersion({ models });
  const directoryPublisherV1 = server.makeActor({
    definition: server.defineAggregateActor({ name: 'directoryPublisher' }),
    version: 1,
    db,
    subscribable: true,
    selections: {
      invitation: db.findMany(local, { where: { visible: { eq: true } } }),
    },
    exposedModels: models,
  });
  const { invitation } = sdk.aggregateSelectionModels('invitations', models);
  const usersService = sdk.defineService({ name: 'users' });
  const users = server.makeService({
    definition: usersService,
    version: 1,
    models: {},
    subscriptions: {
      invitations: { aggregate, version: 2, actor: directoryPublisherV1 },
    },
  });
  const command = selectionCommandName('invitations');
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
        const consumer = server.makeService({
          definition: usersService,
          version: 1,
          models: {},
          subscriptions: {
            // @ts-expect-error An Aggregate Actor must opt in before a Service can subscribe.
            invitations: { aggregate, version: 2, actor: unpublished },
          },
        });
        expect(() =>
          server.makeSystem({
            name: 'chatroom',
            aggregates: { team: { releases: { 2: team } } },
            services: { users: { releases: { 1: consumer } } },
          }),
        ).toThrow(
          'Service subscription invitations requires subscribable: true on team@2.unpublished@1',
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
        attributes: { email: local.attributes.email },
        indexes: [],
      }),
    ],
    [
      'substituted',
      sdk.makeModel({
        definition,
        version: 1,
        attributes: local.attributes,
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

  it('keeps source attributes read-only without imposing global uniqueness', () => {
    expect(users.subscriptions.invitations.invitation).toBe(invitation);
    expect(invitation.aggregateSource).toBe(local);
    expect(invitation.attributes).toEqual({
      email: sdk.primitives.text(),
      visible: local.attributes.visible,
      note: local.attributes.note,
    });
    expect(() => invitation.operations).toThrow('read-only');
    expect(makeServiceSpec(users).subscriptions).toEqual({
      invitations: {
        aggregateName: 'team',
        aggregateVersion: 2,
        actorName: 'directoryPublisher',
        actorVersion: 1,
      },
    });
  });

  it('merges the hidden subscription grant with authored System selections and grants', () => {
    const profile = sdk.makeLimitedModel({
      definition: { name: 'profile', abbreviation: 'pro' },
      version: 1,
      attributes: { email: local.attributes.email },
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
        invitations: { aggregate, version: 2, actor: directoryPublisherV1 },
      },
      actors: { system },
    });
    const authored: IAnyServiceRelease = first;
    const upgraded: IAnyServiceRelease = server.upgradeService({
      branchFrom: first,
      version: 2,
    });
    expect(upgraded.actors.system).toBe(authored.actors.system);
    expect(upgraded.contracts[command]).toBe(authored.contracts[command]);
    expect(authored.actors.system?.version).toBe(system.version);
    expect(authored.actors.system?.contracts.refresh).toBe(refresh);
    expect(authored.actors.system?.contracts[command]).toBe(
      authored.contracts[command],
    );
    expect(authored.actors.system?.capturedSelections.profile).toBe(
      system.capturedSelections.profile,
    );
    expect(
      authored.actors.system?.capturedSelections.invitations_invitation?.model,
    ).toBe(invitation);
    expect(system.contracts).not.toHaveProperty(command);
    const restricted = sdk.makeQueryDbVersion({
      models: { invitations_invitation: invitation },
    });
    const filtered = server.makeActor({
      definition: server.defineServiceActor({ name: 'system' }),
      version: 1,
      db: restricted,
      selections: {
        invitations_invitation: restricted.findMany(invitation, { limit: 1 }),
      },
    });
    expect(() =>
      server.makeService({
        definition: usersService,
        version: 1,
        models: {},
        subscriptions: {
          invitations: { aggregate, version: 2, actor: directoryPublisherV1 },
        },
        actors: { system: filtered },
      }),
    ).toThrow('unrestricted System selection');
  });

  it('inherits the exact generated grant and removes it when rebuilding without the subscription', () => {
    const second = server.upgradeService({ branchFrom: users, version: 2 });
    const one: IAnyServiceRelease = users;
    const two: IAnyServiceRelease = second;
    assert(one.contracts[command]);
    expect(two.contracts[command]).toBe(one.contracts[command]);
    expect(two.actors.system).toBe(one.actors.system);
    const rebuilt = server.upgradeService({
      rebuildFrom: second,
      version: 3,
      subscriptions: { invitations: null },
    });
    expect(rebuilt.models).toEqual({});
    expect(rebuilt.contracts).toEqual({});
    expect(rebuilt.actors).toEqual({});
  });

  it('requires the Team as well as the invitation ID for a Users lookup', () => {
    const usersDb = sdk.makeQueryDbVersion({ models: users.models });
    // This valid invitation ID is also the private key for Red's inv_offer.
    const id = 'inv_3:red:inv_offer';
    expect(() =>
      usersDb.findFirst(invitation, {
        where: { AND: [{ OR: [{ NOT: { id: { eq: id } } }] }] },
      }),
    ).toThrow('whereSource({ aggregateId, id })');
    const where = invitation.whereSource({ aggregateId: 'blue', id });
    const query = usersDb.findFirst(invitation, { where });
    const read = prepareReadQuery(query);
    const wire = Schema.decodeUnknownSync(ReadQuerySchema)(
      JSON.parse(JSON.stringify(read.request)),
    );
    expect(
      compileReadQuery({ models: users.models, query: wire }).builtQuery,
    ).toEqual(read.builtQuery);

    // The caller can still replace a nested filter before the live read.
    where.id = { eq: id };
    expect(() => prepareReadQuery(query)).toThrow(
      'whereSource({ aggregateId, id })',
    );
  });

  it('allows source fields named aggregateId and resourceId', () => {
    for (const name of ['aggregateId', 'resourceId']) {
      const model = sdk.makeLimitedModel({
        definition,
        version: 1,
        attributes: { [name]: sdk.primitives.text() },
        indexes: [],
      });
      const copy = sdk.aggregateSelectionModels('invitations', {
        invitation: model,
      });
      expect(copy.invitation.attributes).toEqual(model.attributes);
    }
  });

  it('rejects ownership and command name collisions', () => {
    expect(() =>
      server.makeService({
        definition: usersService,
        version: 1,
        subscriptions: {
          invitations: { aggregate, version: 2, actor: directoryPublisherV1 },
        },
        models: {
          invitations_invitation: sdk.makeModel({
            version: 1,
            attributes: { email: local.attributes.email },
            indexes: [],
            definition: sdk.defineModel({
              name: 'invitations_invitation',
              abbreviation: 'inv',
            }),
          }),
        },
      }),
    ).toThrow('cannot be owned');
    expect(() =>
      server.makeService({
        definition: usersService,
        version: 1,
        models: { invitations_invitation: invitation },
      }),
    ).toThrow('cannot be owned');
    expect(() =>
      server.makeAggregate({
        definition: aggregate,
        version: 1,
        models: { invitations_invitation: invitation },
        actors: {},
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
          invitations: { aggregate, version: 2, actor: directoryPublisherV1 },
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
          invitations: { aggregate, version: 2, actor: directoryPublisherV1 },
        },
        extensions: { [command]: extension },
      }),
    ).toThrow('reserves command');
  });

  it('rejects authored operations and extensions even with the underlying model descriptors', () => {
    const operations = { write: modelOperationDefinitions(invitation).create };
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
          invitations: { aggregate, version: 2, actor: directoryPublisherV1 },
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
          invitations: { aggregate, version: 2, actor: directoryPublisherV1 },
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
            email: local.attributes.email,
            visible: local.attributes.visible,
            note: local.attributes.note,
          },
          models: { invitation: { model: local, fields: [] } },
          operations: {
            create: local.operations.create,
            update: local.operations.update,
          },
          program: Effect.fn('save')(function* ({ db, payload, operations }) {
            const { invitationId: resourceId, ...attributes } = payload;
            const current = yield* db.findFirst(local, {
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
          selections: { invitation: db.findMany(local) },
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
            invitations: { aggregate, version: 2, actor: directoryPublisherV1 },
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
        const usersDb = sdk.makeQueryDbVersion({ models: users.models });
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
              where: invitation.whereSource({ aggregateId, id: invitationId }),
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
