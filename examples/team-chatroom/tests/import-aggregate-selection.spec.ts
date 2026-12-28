import { assert, describe, expect, it } from '@effect/vitest';
import { modelOperationDefinitions } from '@zerospin/core/contracts/modelOperationDefinitions';
import { makeServiceSpec } from '@zerospin/core/declaration/makeReleaseSpecs';
import { selectionCommandName } from '@zerospin/core/models/importAggregateSelection';
import type { IAnyServiceRelease } from '@zerospin/core/service/types';
import * as sdk from '@zerospin/sdk';
import * as server from '@zerospin/sdk/server';
import { makeSystemHarness } from '@zerospin/sdk/testing';
import * as Effect from 'effect/Effect';

describe('Team invitation selection imports', () => {
  const aggregate = sdk.defineAggregate({ name: 'team' });
  const source = {
    definition: { name: 'invitation', abbreviation: 'inv' },
    version: 1,
    attributes: { email: sdk.primitives.text({ unique: true }) },
    indexes: [],
  } as const;
  const publication = {
    aggregate,
    aggregateVersion: 2,
    actorName: 'directory',
    namespace: 'invitations',
    actorVersion: 1,
    model: sdk.makeLimitedModel(source),
  };
  const invitation = sdk.importAggregateSelection(publication);
  const service = {
    definition: sdk.defineService({ name: 'users' }),
    version: 1,
    models: {},
    imports: { invitation },
  } as const;
  const command = selectionCommandName('invitation');
  const refresh = sdk.makeContract({
    definition: sdk.defineServiceContract('refresh'),
    version: 1,
    payload: {},
  });

  it('exposes source addresses without granting application writes or global uniqueness', () => {
    const users = server.makeService(service);
    expect(users.models.invitation).toBe(invitation);
    expect(invitation.attributes).toEqual({
      email: sdk.primitives.text(),
      aggregateId: sdk.primitives.text(),
      resourceId: sdk.primitives.id({ abbreviation: 'inv' }),
    });
    expect(() => invitation.operations).toThrow('read-only');
    expect(makeServiceSpec(users).imports).toEqual({
      invitation: {
        aggregateName: 'team',
        aggregateVersion: 2,
        actorName: 'directory',
        namespace: 'invitations',
        actorVersion: 1,
      },
    });
  });

  it('merges the hidden import grant with authored System selections and grants', () => {
    const profile = sdk.makeLimitedModel({
      ...source,
      definition: { name: 'profile', abbreviation: 'pro' },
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
      ...service,
      models,
      actors: { system },
    });
    const users: IAnyServiceRelease = first;
    const upgraded: IAnyServiceRelease = server.upgradeService({
      branchFrom: first,
      version: 2,
    });
    expect(upgraded.actors.system).toBe(users.actors.system);
    expect(upgraded.contracts[command]).toBe(users.contracts[command]);
    expect(users.actors.system?.version).toBe(system.version);
    expect(users.actors.system?.contracts.refresh).toBe(refresh);
    expect(users.actors.system?.contracts[command]).toBe(
      users.contracts[command],
    );
    expect(users.actors.system?.capturedSelections.profile).toBe(
      system.capturedSelections.profile,
    );
    expect(users.actors.system?.capturedSelections.invitation?.model).toBe(
      invitation,
    );
    expect(system.contracts).not.toHaveProperty(command);
    const restricted = sdk.makeQueryDbVersion({ models: { invitation } });
    const filtered = server.makeActor({
      definition: server.defineServiceActor({ name: 'system' }),
      version: 1,
      db: restricted,
      selections: { invitation: restricted.findMany(invitation, { limit: 1 }) },
    });
    expect(() =>
      server.makeService({ ...service, actors: { system: filtered } }),
    ).toThrow('unrestricted System selection');
  });

  it('inherits the exact generated grant and removes it when rebuilding without the import', () => {
    const first = server.makeService(service);
    const second = server.upgradeService({ branchFrom: first, version: 2 });
    const one: IAnyServiceRelease = first;
    const two: IAnyServiceRelease = second;
    assert(one.contracts[command]);
    expect(two.contracts[command]).toBe(one.contracts[command]);
    expect(two.actors.system).toBe(one.actors.system);
    const rebuilt = server.upgradeService({
      rebuildFrom: second,
      version: 3,
      imports: { invitation: null },
    });
    expect(rebuilt.models).toEqual({});
    expect(rebuilt.contracts).toEqual({});
    expect(rebuilt.actors).toEqual({});
  });

  it('rejects address, ownership and command name collisions', () => {
    for (const name of ['aggregateId', 'resourceId']) {
      const model = sdk.makeLimitedModel({
        ...source,
        attributes: { [name]: sdk.primitives.text() },
      });
      expect(() =>
        sdk.importAggregateSelection({ ...publication, model }),
      ).toThrow(name);
    }
    expect(() =>
      server.makeService({
        ...service,
        models: { invitation: publication.model },
      }),
    ).toThrow('conflicts');
    expect(() =>
      server.makeService({ ...service, models: { invitation }, imports: {} }),
    ).toThrow('Service imports');
    expect(() =>
      server.makeAggregate({
        definition: aggregate,
        version: 1,
        models: { invitation },
        actors: {},
      }),
    ).toThrow('cannot own');
    const collision = sdk.makeContract({
      definition: sdk.defineServiceContract(command),
      version: 1,
      payload: {},
    });
    expect(() =>
      server.makeService({ ...service, contracts: { [command]: collision } }),
    ).toThrow('reserves command');
    const extension = server.makeServiceContractExtension(collision, {
      models: {},
      operations: {},
      program: () => Effect.void,
    });
    expect(() =>
      server.makeService({ ...service, extensions: { [command]: extension } }),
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
      server.makeService({ ...service, contracts: { write } }),
    ).toThrow('read-only');
    const extension = server.makeServiceContractExtension(refresh, {
      models: {},
      operations,
      program: () => Effect.void,
    });
    expect(() =>
      server.makeService({
        ...service,
        contracts: { refresh },
        extensions: { refresh: extension },
      }),
    ).toThrow('read-only');
  });

  it.effect(
    'publishes only selected fields to Users and Search and retracts rows from both',
    () =>
      Effect.gen(function* () {
        const local = sdk.makeModel({
          ...source,
          attributes: {
            ...source.attributes,
            visible: sdk.primitives.boolean(),
            note: sdk.primitives.text(),
          },
        });
        const models = { invitation: local };
        const db = sdk.makeQueryDbVersion({ models });
        const save = sdk.makeContract({
          definition: sdk.defineAggregateContract('save'),
          version: 1,
          payload: {
            invitationId: sdk.primitives.id({ abbreviation: 'inv' }),
            ...local.attributes,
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
        const directory = server.makeActor({
          definition: server.defineAggregateActor({ name: 'directory' }),
          version: 1,
          db,
          selections: {
            invitation: db.findMany(local, {
              where: { visible: { eq: true } },
            }),
          },
          publication: {
            exposedModels: { invitation: publication.model },
          },
        });
        const team = server.makeAggregate({
          definition: aggregate,
          version: 2,
          models,
          actors: { system: systemActor, directory },
        });
        const users = server.makeService(service);
        const search = server.makeService({
          ...service,
          definition: sdk.defineService({ name: 'search' }),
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
        const query = sdk
          .makeQueryDbVersion({ models: users.models })
          .findMany(invitation);
        const rows = [
          ['cmd_other', 'inv_other', false, 'other@example.org'],
          ['cmd_hidden', 'inv_offer', false, 'alice@example.org'],
          ['cmd_enter', 'inv_offer', true, 'alice@example.org'],
          ['cmd_update', 'inv_offer', true, 'bob@example.org'],
          ['cmd_leave', 'inv_offer', false, 'bob@example.org'],
          ['cmd_enter_again', 'inv_offer', true, 'bob@example.org'],
        ] as const;
        let importedId: string | undefined;
        for (const [id, invitationId, visible, email] of rows) {
          yield* harness.push({
            id,
            kind: 'actor',
            actorName: 'system',
            actorVersion: 1,
            origin: 'system',
            aggregateName: 'team',
            aggregateVersion: 2,
            aggregateId: 'red',
            commandName: 'save',
            contractVersion: 1,
            payload: { invitationId, visible, email, note: 'private' },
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
          if (!visible) {
            expect(offers, id).toEqual([]);
            continue;
          }
          expect(offers, id).toHaveLength(1);
          const [row] = offers;
          assert(row);
          importedId ??= row.id;
          expect(row, id).toMatchObject({
            id: importedId,
            aggregateId: 'red',
            resourceId: invitationId,
            email,
          });
          expect(row).not.toHaveProperty('note');
          expect(row).not.toHaveProperty('visible');
        }
      }),
  );
});
