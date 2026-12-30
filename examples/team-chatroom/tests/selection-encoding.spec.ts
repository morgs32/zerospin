import { expect, it } from '@effect/vitest';
import { makeResourceDbConfig } from '@zerospin/core/drizzle/make/makeDbConfig/makeDbConfig';
import { executeQuerySelection } from '@zerospin/core/models/reads/executeQuerySelection';
import { readEnrolledSelection } from '@zerospin/core/models/reads/readActorSelection';
import type { IAnyModels } from '@zerospin/core/models/types';
import { makeConfig } from '@zerospin/core/system/make/makeConfig';
import { openHarnessDb } from '@zerospin/core/testing/systemHarness/openHarnessDb';
import * as sdk from '@zerospin/sdk';
import * as server from '@zerospin/sdk/server';
import * as Effect from 'effect/Effect';
import { identity } from 'effect/Function';
import * as Layer from 'effect/Layer';
import * as Schema from 'effect/Schema';
import * as SchemaTransformation from 'effect/SchemaTransformation';
import { vi } from 'vitest';

/* oxlint-disable eslint/no-restricted-imports -- Exercise the receiving ServiceVersionRepo with the published Team row. */
import { materializeCommandTx } from '../../../packages/owner-release-worker/src/ServiceVersionRepo/materializeCommandTx.ts';
import { encodeSelectionPayload } from '../../../packages/system-worker/src/commandOperations/selectionDelivery.ts';
import { serviceVersionRepoDbConfig } from '../../../packages/system-worker/src/ServiceVersionRepo/serviceVersionRepoDbConfig.ts';
/* oxlint-enable eslint/no-restricted-imports */

vi.mock('cloudflare:workers', () => ({ env: {} }));

it.effect(
  'publishes and materializes the exact stored JSON without invoking the model encoder',
  () =>
    Effect.gen(function* () {
      const label = Schema.String.pipe(
        Schema.decodeTo(
          Schema.String,
          SchemaTransformation.transform({
            decode: decodeURIComponent,
            encode: () => {
              throw new Error('Cannot re-encode a published label');
            },
          }),
        ),
      );
      const invitation = sdk.makeModel({
        definition: sdk.defineModel({
          name: 'invitation',
          abbreviation: 'inv',
        }),
        version: 1,
        attributes: { label: sdk.primitives.json({ schema: label }) },
        indexes: [],
      });
      const models = { invitation };
      const query = sdk.makeQueryDbVersion({ models });
      const publisher = server.makeActor({
        definition: server.defineAggregateActor({ name: 'publisher' }),
        version: 1,
        db: query,
        subscribable: true,
        selections: { invitation: query.findMany(invitation) },
        exposedModels: models,
      });
      const aggregate = sdk.defineAggregate({ name: 'team' });
      const team = server.makeAggregate({
        definition: aggregate,
        version: 1,
        models,
        actors: { publisher },
      });
      const db = yield* openHarnessDb(makeResourceDbConfig(team));
      const row = {
        id: 'inv_jo',
        label: '"%2FJo"',
        createdAt: new Date(1),
        updatedAt: new Date(2),
      } as const;
      db.insert(invitation.drizzleSchema).values(row).run();
      const selection = {
        aggregateId: 'red',
        actorName: 'publisher',
        actorVersion: 1,
      };
      const published = yield* readEnrolledSelection({
        db,
        release: team,
        selection,
      });
      expect(published).toEqual([
        { ...row, modelName: 'invitation', version: 1 },
      ]);
      const users = server.makeService({
        definition: sdk.defineService({ name: 'users' }),
        version: 1,
        models: {},
        subscriptions: {
          publisher: { aggregate, version: 1, actor: publisher },
        },
      });
      const system = server.makeSystem({
        name: 'chatroom',
        aggregates: { team: { releases: { 1: team } } },
        services: { users: { releases: { 1: users } } },
      });
      const key = {
        serviceName: 'users',
        serviceVersion: 1,
        systemId: 'chatroom',
      };
      const binding = {
        ...selection,
        ...key,
        aggregateName: 'team',
        aggregateVersion: 1,
        namespace: 'publisher',
      };
      const storageModels: IAnyModels = users.models;
      const replica = yield* openHarnessDb(
        makeResourceDbConfig({
          models: storageModels,
          subscriptions: users.subscriptions,
          otherTables: serviceVersionRepoDbConfig.tables,
        }),
      );
      const payload = yield* encodeSelectionPayload(binding, {
        _tag: 'Initial',
        sourceIndex: 1,
        changes: { upserted: published, deleted: [] },
      });
      const { managedRuntime } = makeConfig({ system });
      yield* Effect.addFinalizer(() =>
        Effect.promise(() => managedRuntime.dispose()),
      );
      const evaluated = yield* materializeCommandTx(replica, {
        serviceRelease: users,
        key,
        mode: 'original',
        commitWithRecovery: identity,
        row: {
          serviceName: 'users',
          serviceVersion: 1,
          serviceIndex: 1,
          id: 'cmd_invite',
          kind: 'actor',
          origin: 'selection',
          sourceIndex: 1,
          actorName: 'system',
          actorVersion: 1,
          commandName: 'importSelection_publisher',
          contractVersion: 1,
          payload,
          outcome: null,
        },
      }).pipe(
        Effect.provide(Layer.effectContext(managedRuntime.contextEffect)),
      );
      expect(evaluated?.outcome._tag).toBe('Success');
      expect(replica.select().from(invitation.drizzleSchema).get()).toEqual({
        ...row,
        id: 'inv_3:red:inv_jo',
      });
      const declarations = {
        models: users.models,
        subscriptions: users.subscriptions,
      };
      const isolated = sdk.makeQueryDbVersion(declarations);
      const result = yield* executeQuerySelection({
        db: replica,
        ...declarations,
        selection: isolated.findFirst(invitation, {
          where: sdk.whereSource(invitation, {
            aggregateId: 'red',
            id: 'inv_jo',
          }),
        }),
      });
      expect(result).toMatchObject({
        aggregateId: 'red',
        resource: { ...row, label: '/Jo' },
      });
      expect(evaluated?.operations).toMatchObject([
        {
          operationName: 'create',
          body: JSON.stringify({
            attributes: { label: row.label },
            sourceTime: { createdAt: row.createdAt, updatedAt: row.updatedAt },
          }),
        },
      ]);
    }),
);
