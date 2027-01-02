import { describe, expect, expectTypeOf, it } from '@effect/vitest';
import { makeServiceSpec } from '@zerospin/core/declaration/makeReleaseSpecs';
import { makeResourceDbConfig } from '@zerospin/core/drizzle/make/makeDbConfig/makeDbConfig';
import { prepareReadQuery } from '@zerospin/core/models/make/makeQueryDbVersion';
import { compileReadQuery } from '@zerospin/core/models/reads/compileReadQuery';
import { readEnrolledSelection } from '@zerospin/core/models/reads/readActorSelection';
import { ReadQuerySchema } from '@zerospin/core/models/reads/ReadQuerySchema';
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

import {
  profile,
  definition as profileDefinition,
} from './selection/profileV1.ts';
import { saveProfile } from './selection/saveProfileV1.ts';

describe('Team invitation subscriptions', () => {
  it('pins Users to the opted-in Team publisher and its complete invitation model', () => {
    const team = system.aggregates.team.releases[2];
    const users = system.services.users.releases[1];
    expect(makeServiceSpec(users).subscriptions).toMatchObject({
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
  const publisherDefinition = server.defineAggregateActor({
    name: 'directoryPublisher',
  });
  const directoryPublisherV1 = server.makeActor({
    definition: publisherDefinition,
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
  const command: string = 'startSubscription';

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
              aggregateName: 'team',
              serviceName: 'users',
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

  const limitedInvitation = sdk.makeLimitedModel({
    definition,
    version: 1,
    attributes: { email: invitation.attributes.email },
    indexes: [],
  });
  const limitedPublisher = server.makeActor({
    definition: publisherDefinition,
    version: 1,
    db,
    subscribable: true,
    exposedModels: { invitation: limitedInvitation },
    selections: directoryPublisherV1.selections,
  });

  it('compiles an Aggregate publisher with the exact exposed model', () => {
    const team = server.makeAggregate({
      definition: aggregate,
      version: 2,
      models,
      actors: { directoryPublisher: limitedPublisher },
    });
    const search = server.makeService({
      definition: usersService,
      version: 1,
      models: {},
      subscriptions: {
        directoryPublisher: { aggregate, version: 2, actor: limitedPublisher },
      },
    });
    const system = server.makeSystem({
      name: 'chatroom',
      aggregates: { team: { releases: { 2: team } } },
      services: { users: { releases: { 1: search } } },
    });

    const queryDb = sdk.makeQueryDbVersion(search);
    expect(queryDb.models.invitation).toBe(limitedInvitation);
    expectTypeOf<
      keyof typeof queryDb.models.invitation.attributes
    >().toEqualTypeOf<'email'>();
    expect(() =>
      // @ts-expect-error The subscribed model uses the publisher's limited declaration.
      queryDb.findMany(invitation),
    ).toThrow('Read must use the exact declared model for invitation');
    expect(() =>
      queryDb.findMany(limitedInvitation, {
        // @ts-expect-error The publisher did not expose note.
        where: { note: { eq: 'private' } },
      }),
    ).toThrow();
    const spec = server.makeSystemSpec({ system });
    expect(
      spec.aggregates.team?.actorVersions.directoryPublisher?.[1]?.exposedModels
        ?.invitation?.attributes,
    ).toEqual(['email']);
    expect(
      spec.services.users?.modelVersions.invitation?.[1]?.attributes,
    ).toEqual(['email']);
  });

  it('rejects a contract requiring an omitted field', () => {
    const readNote = sdk.makeContract({
      definition: sdk.defineServiceContract('readNote'),
      version: 1,
      payload: {},
      models: { invitation: { model: invitation, fields: ['note'] } },
      operations: { write: profile.operations.create },
      program: ({ operations }) =>
        operations.write({
          resourceId: 'pro_read-note',
          attributes: { username: 'fixture', organizationId: 'red' },
        }),
    });
    const consumer = server.makeService({
      definition: usersService,
      version: 1,
      models: { profile },
      subscriptions: {
        directoryPublisher: {
          aggregate,
          version: 2,
          actor: limitedPublisher,
        },
      },
      contracts: { readNote },
    });
    const team = server.makeAggregate({
      definition: aggregate,
      version: 2,
      models,
      actors: { directoryPublisher: limitedPublisher },
    });
    expect(() =>
      server.makeSystem({
        name: 'chatroom',
        aggregates: { team: { releases: { 2: team } } },
        services: { users: { releases: { 1: consumer } } },
      }),
    ).toThrow('read field invitation.note is incompatible');
  });

  it('rejects a publisher substituting an ordinary model for its owned model', () => {
    const substitute = sdk.makeModel({
      definition,
      version: 1,
      attributes: invitation.attributes,
      indexes: [],
    });
    const publisher = server.makeActor({
      definition: publisherDefinition,
      version: 1,
      db,
      subscribable: true,
      exposedModels: { invitation: substitute },
      selections: directoryPublisherV1.selections,
    });
    const team = server.makeAggregate({
      definition: aggregate,
      version: 2,
      models,
      actors: { directoryPublisher: publisher },
    });
    expect(() =>
      server.makeSystem({
        name: 'chatroom',
        aggregates: { team: { releases: { 2: team } } },
      }),
    ).toThrow(
      'Actor directoryPublisher must expose its canonical model invitation or a limited model',
    );
  });

  it('reuses the Aggregate declaration without changing its source constraints', () => {
    expect(users.models).toEqual({});
    expect(
      users.subscriptions.directoryPublisher.actor.exposedModels.invitation,
    ).toBe(invitation);
    expect(invitation.attributes.email).toEqual(
      sdk.primitives.text({ unique: true }),
    );
    expect(makeServiceSpec(users).subscriptions).toMatchObject({
      directoryPublisher: {
        aggregateName: 'team',
        aggregateVersion: 2,
        actorName: 'directoryPublisher',
        actorVersion: 1,
      },
    });
  });

  it('inherits the trusted grant without exposing private subscription commands', () => {
    const first = server.makeService({
      definition: usersService,
      version: 1,
      models: { profile },
      subscriptions: users.subscriptions,
      contracts: { saveProfile },
    });
    const second = server.upgradeService({ branchFrom: first, version: 2 });
    const systemApi = server.makeSystemApi({
      url: 'https://instance.test',
      secretKey: 'test',
    });
    for (const release of [first, second]) {
      expect(release.contracts).toEqual({ saveProfile });
      expect(systemApi.getServiceApi(release)).toHaveProperty('saveProfile');
      expect(systemApi.getServiceApi(release)).not.toHaveProperty(command);
      const spec = makeServiceSpec(release);
      expect(spec.trustedContracts).toEqual({ saveProfile: 1 });
      expect(spec.contracts).toEqual({ saveProfile: 1 });
    }
  });

  it('keeps private contracts only while the release subscribes', () => {
    const second = server.upgradeService({ branchFrom: users, version: 2 });
    expect(makeServiceSpec(second).subscriptions).toEqual(
      makeServiceSpec(users).subscriptions,
    );
    expect(makeServiceSpec(second).contracts).toEqual({});
    const rebuilt = server.upgradeService({
      rebuildFrom: second,
      version: 3,
      subscriptions: { directoryPublisher: null },
    });
    expect(rebuilt.models).toEqual({});
    expect(rebuilt.contracts).toEqual({});
    expect(rebuilt.actors).toEqual({});
    expect(makeServiceSpec(rebuilt).contracts).toEqual({});
    expect(makeServiceSpec(rebuilt).subscriptions).toBeUndefined();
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
      payload: { profileId: sdk.modelId({ model: profileDefinition }) },
      operations: { remove: profile.operations.delete },
      program: ({ payload, operations }) =>
        operations.remove({ resourceId: payload.profileId }),
    });
    expect(() =>
      server.makeService({
        definition: usersService,
        version: 1,
        models: { profile },
        subscriptions: {
          directoryPublisher: {
            aggregate,
            version: 2,
            actor: directoryPublisherV1,
          },
        },
        contracts: { [command]: collision },
      }),
    ).toThrow(`Reserved trusted command name ${command}`);
    expect(() =>
      server.makeServiceContractExtension(collision, {
        models: {},
        operations: { remove: profile.operations.delete },
        program: ({ payload, operations }) =>
          operations.remove({ resourceId: payload.profileId }),
      }),
    ).toThrow(
      'A contract extension requires an exact ordinary Service contract',
    );
  });

  it('rejects authored operations and extensions on the original model', () => {
    const operations = { remove: invitation.operations.delete };
    const write = sdk.makeContract({
      definition: sdk.defineServiceContract('write'),
      version: 1,
      payload: { invitationId: sdk.modelId({ model: definition }) },
      operations,
      program: ({ payload, operations }) =>
        operations.remove({ resourceId: payload.invitationId }),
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
    const extension = server.makeServiceContractExtension(saveProfile, {
      models: {},
      operations,
      program: ({ payload, operations }) =>
        operations.remove({
          resourceId: sdk.prefixId(invitation, payload.userId),
        }),
    });
    expect(() =>
      server.makeService({
        definition: usersService,
        version: 1,
        models: { profile },
        subscriptions: {
          directoryPublisher: {
            aggregate,
            version: 2,
            actor: directoryPublisherV1,
          },
        },
        contracts: { saveProfile },
        extensions: { saveProfile: extension },
      }),
    ).toThrow('read-only');
  });

  it.effect(
    'reads limited invitations and isolates changes to equal IDs by source',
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
        const team = server.makeAggregate({
          definition: aggregate,
          version: 2,
          models,
          contracts: { save },
          actors: {
            directoryPublisher: limitedPublisher,
          },
        });
        const readEmail = sdk.makeContract({
          definition: sdk.defineServiceContract('readEmail'),
          version: 1,
          payload: {
            aggregateId: sdk.primitives.text(),
          },
          models: {
            invitation: { model: limitedInvitation, fields: ['email'] },
          },
          operations: { save: profile.operations.create },
          program: Effect.fn('readEmail')(function* ({
            db,
            payload,
            operations,
          }) {
            const row = yield* db.findFirst(limitedInvitation, {
              where: sdk.whereSource(limitedInvitation, {
                aggregateId: payload.aggregateId,
                id: 'inv_offer',
              }),
            });
            if (row) {
              yield* operations.save({
                resourceId: 'pro_reader',
                attributes: {
                  organizationId: payload.aggregateId,
                  username: row.email,
                },
              });
            }
          }),
        });
        const users = server.makeService({
          definition: usersService,
          version: 1,
          models: { profile },
          contracts: { readEmail },
          subscriptions: {
            directoryPublisher: {
              aggregate,
              version: 2,
              actor: limitedPublisher,
            },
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
              actor: limitedPublisher,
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
        const query = usersDb.findMany(limitedInvitation);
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
          [
            'cmd_private_edit',
            'red',
            true,
            'bob@example.org',
            'private change',
          ],
          ['cmd_leave', 'red', false, 'bob@example.org'],
          ['cmd_enter_again', 'red', true, 'bob@example.org'],
        ] as const;
        for (const [
          id,
          aggregateId,
          visible,
          email,
          note = 'welcome',
        ] of rows) {
          const saved = yield* harness.systemApi
            .getAggregateApi(team, aggregateId)
            .save({
              invitationId,
              visible,
              email,
              note,
            });
          expect(saved._tag, id).toBe('Success');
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
          for (const offer of offers) {
            expect(Object.keys(offer.resource).sort()).toEqual([
              'createdAt',
              'email',
              'id',
              'modelName',
              'updatedAt',
              'version',
            ]);
          }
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
            query: usersDb.findFirst(limitedInvitation, {
              where: sdk.whereSource(limitedInvitation, {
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
            },
          });
        }
        expect(
          yield* harness.systemApi.getServiceApi(users).readEmail({
            aggregateId: 'red',
          }),
        ).toMatchObject({ _tag: 'Success' });
        expect(
          yield* harness.systemApi.executeServiceQuery({
            serviceName: 'users',
            serviceVersion: 1,
            query: usersDb.findMany(profile),
          }),
        ).toMatchObject([{ id: 'pro_reader', username: 'bob@example.org' }]);
        yield* harness.systemApi.getAggregateApi(team, 'red').save({
          invitationId,
          visible: true,
          email: 'pending@example.org',
          note: 'welcome',
        });
        yield* harness.endAggregateSubscription({
          aggregateName: 'team',
          aggregateVersion: 2,
          aggregateId: 'red',
          serviceName: 'users',
          namespace: 'directoryPublisher',
        });
        const usersOffers = { serviceName: 'users', serviceVersion: 1, query };
        const searchOffers = { ...usersOffers, serviceName: 'search' };
        expect(
          yield* harness.systemApi.executeServiceQuery(usersOffers),
        ).toHaveLength(2);
        yield* harness.flush();
        expect(
          yield* harness.systemApi.executeServiceQuery(usersOffers),
        ).toMatchObject([blueOffer]);
        const stillSubscribed =
          yield* harness.systemApi.executeServiceQuery(searchOffers);
        expect(stillSubscribed).toHaveLength(2);
        expect(
          stillSubscribed.find(row => row.aggregateId === blue),
        ).toMatchObject(blueOffer);
        expect(
          stillSubscribed.find(row => row.aggregateId === 'red'),
        ).toMatchObject({
          resource: { id: invitationId, email: 'pending@example.org' },
        });
        yield* harness.systemApi.getAggregateApi(team, 'red').save({
          invitationId,
          visible: true,
          email: 'later@example.org',
          note: 'welcome',
        });
        yield* harness.flush();
        expect(
          yield* harness.systemApi.executeServiceQuery(usersOffers),
        ).toMatchObject([blueOffer]);
      }),
  );
});
