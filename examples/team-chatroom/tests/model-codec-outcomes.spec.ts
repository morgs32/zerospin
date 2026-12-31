import { assert, describe, expect, it } from '@effect/vitest';
import type { IContractReadDb } from '@zerospin/core/contracts/make/makeContractReadDb';
import type { IRecordingOperations } from '@zerospin/core/contracts/operationDefinition';
import type { IProjectedReadModels } from '@zerospin/core/contracts/readProjection';
import { makeResourceDbConfig } from '@zerospin/core/drizzle/make/makeDbConfig/makeDbConfig';
import type { IAnyModels } from '@zerospin/core/models/types';
import { makeConfig } from '@zerospin/core/system/make/makeConfig';
import { openHarnessDb } from '@zerospin/core/testing/systemHarness/openHarnessDb';
import * as sdk from '@zerospin/sdk';
import * as server from '@zerospin/sdk/server';
import {
  aggregateVersionRepoDbConfig,
  materializeCommandTx as materializeAggregate,
} from '@zerospin/system-worker/nativeAggregateSystem';
import { sql } from 'drizzle-orm';
import * as Effect from 'effect/Effect';
import * as Exit from 'effect/Exit';
import { identity } from 'effect/Function';
import * as Layer from 'effect/Layer';
import * as Schema from 'effect/Schema';
import * as SchemaTransformation from 'effect/SchemaTransformation';
import { afterAll, afterEach, vi } from 'vitest';

/* oxlint-disable eslint/no-restricted-imports -- Exercise the production Service materialization transaction. */
import { materializeCommandTx as materializeService } from '../../../packages/owner-release-worker/src/ServiceVersionRepo/materializeCommandTx.ts';
import { serviceVersionRepoDbConfig } from '../../../packages/system-worker/src/ServiceVersionRepo/serviceVersionRepoDbConfig.ts';
/* oxlint-enable eslint/no-restricted-imports */

vi.mock('cloudflare:workers', () => ({ env: {} }));

const encode = vi.fn((name: string) => {
  if (name === 'throw') throw new Error('encoder failed');
  if (name === 'lossy') return 'changed';
  return encodeURIComponent(name);
});
afterEach(() => {
  encode.mockReset();
});
const profile = sdk.makeModel({
  definition: sdk.defineModel({ name: 'profile', abbreviation: 'pro' }),
  version: 1,
  indexes: [],
  attributes: {
    name: sdk.primitives.json({
      schema: Schema.String.pipe(
        Schema.decodeTo(
          Schema.String,
          SchemaTransformation.transform({
            encode,
            decode: decodeURIComponent,
          }),
        ),
      ),
    }),
  },
});
const userDirectory = sdk.defineService({ name: 'users' });
const notification = sdk.makeModel({
  definition: sdk.defineModel({
    name: 'profileNotification',
    abbreviation: 'ntf',
  }),
  version: 1,
  indexes: [],
  attributes: { profileId: sdk.primitives.text() },
});
const notify = sdk.makeContract({
  definition: sdk.defineServiceContract('notify'),
  version: 1,
  payload: { profileId: sdk.primitives.text() },
  operations: { create: notification.operations.create },
  program: ({ operations, payload }) =>
    operations.create({
      resourceId: sdk.prefixId(notification, payload.profileId),
      attributes: payload,
    }),
});
const models = { profile: { model: profile, fields: ['name'] } } as const;
const operations = {
  create: profile.operations.create,
  notify: sdk.makeCommandOperation({
    destination: { service: userDirectory, version: 1 },
    contract: notify,
  }),
};
const save = {
  version: 1,
  models,
  operations,
  payload: { name: sdk.primitives.text() },
  guard: (input: { payload: { name: string } }) => {
    const { payload } = input;
    if (payload.name === 'guard') throw new Error('guard failed');
    return Effect.void;
  },
  program: Effect.fn('saveProfile')(function* (input: {
    db: IContractReadDb<IProjectedReadModels<typeof models>>;
    operations: IRecordingOperations<typeof operations>;
    payload: { name: string };
  }) {
    const { db, operations, payload } = input;
    if (payload.name === 'program') throw new Error('program failed');
    if (payload.name === 'catch') {
      return yield* db.findMany(profile).pipe(
        Effect.catchCause(() => Effect.void),
        Effect.asVoid,
      );
    }
    yield* operations.create({
      resourceId: 'pro_jo',
      attributes: { name: '/Jo' },
    });
    yield* operations.notify({ payload: { profileId: 'pro_sam' } });
    yield* operations.create({ resourceId: 'pro_sam', attributes: payload });
  }),
} as const;
const extension = {
  models,
  operations: {},
  program: Effect.fn('afterSave')(function* (input: {
    db: IContractReadDb<IProjectedReadModels<typeof models>>;
    payload: { name: string };
  }) {
    const { db, payload } = input;
    if (payload.name === 'extension') throw new Error('extension failed');
    if (payload.name === 'replace') {
      yield* db
        .findMany(profile)
        .pipe(Effect.catchCause(() => Effect.die('replacement')));
    }
  }),
};
const saveMember = sdk.makeContract({
  definition: sdk.defineAggregateContract('saveProfile'),
  ...save,
});
const saveUser = sdk.makeContract({
  definition: sdk.defineServiceContract('saveProfile'),
  ...save,
});
const team = server.makeAggregate({
  definition: sdk.defineAggregate({ name: 'team' }),
  version: 1,
  models: { profile },
  actors: {},
  contracts: { saveProfile: saveMember },
  extensions: {
    saveProfile: server.makeAggregateContractExtension(saveMember, extension),
  },
});
const directory = server.makeService({
  definition: userDirectory,
  version: 1,
  models: { profile, profileNotification: notification },
  contracts: { saveProfile: saveUser, notify },
  extensions: {
    saveProfile: server.makeServiceContractExtension(saveUser, extension),
  },
});
const rebuiltTeam = server.upgradeAggregate({ rebuildFrom: team, version: 2 });
const rebuiltUsers = server.upgradeService({
  rebuildFrom: directory,
  version: 2,
});
const system = server.makeSystem({
  name: 'chatroom',
  aggregates: { team: { releases: { 1: team, 2: rebuiltTeam } } },
  services: { users: { releases: { 1: directory, 2: rebuiltUsers } } },
});
const { managedRuntime } = makeConfig({ system });
afterAll(() => managedRuntime.dispose());
const runtime = Layer.effectContext(managedRuntime.contextEffect);
const teamStorage: IAnyModels = team.models;
const usersStorage: IAnyModels = directory.models;
const { materializationHead: teamHead, aggregateVersionChainOutbox } =
  aggregateVersionRepoDbConfig.schema;
const { materializationHead: usersHead, serviceVersionChainOutbox } =
  serviceVersionRepoDbConfig.schema;
const profiles = profile.drizzleSchema;
const openTeam = openHarnessDb(
  makeResourceDbConfig({
    models: teamStorage,
    otherTables: aggregateVersionRepoDbConfig.tables,
  }),
);
const openUsers = openHarnessDb(
  makeResourceDbConfig({
    models: usersStorage,
    otherTables: serviceVersionRepoDbConfig.tables,
  }),
);
const aggregate = {
  aggregateName: 'team',
  aggregateVersion: 1,
  aggregateId: 'red',
};
const service = { serviceName: 'users', serviceVersion: 1 };
const teamProps = {
  key: { ...aggregate, systemId: system.name },
  aggregateRelease: team,
  commitWithRecovery: identity,
};
const usersProps = {
  key: { ...service, systemId: system.name },
  serviceRelease: directory,
  commitWithRecovery: identity,
};
const admitted = {
  id: 'cmd_profile',
  origin: 'direct',
  commandName: 'saveProfile',
  contractVersion: 1,
  outcome: null,
} as const;

const refusals = [
  { name: 'guard', code: 'contract-guard-failed' },
  { name: 'program', code: 'contract-program-failed' },
  { name: 'extension', code: 'contract-program-failed' },
  { name: 'lossy', code: 'operation-json-codec-invalid' },
  { name: 'throw', code: 'operation-json-codec-invalid' },
];
const expectedOperations = [
  {
    operationName: 'create',
    body: JSON.stringify({ attributes: { name: '"%2FJo"' } }),
  },
  { operationName: 'command' },
  {
    operationName: 'create',
    body: JSON.stringify({ attributes: { name: '"%2FSam"' } }),
  },
];
const expectedProfiles = [{ name: '"%2FJo"' }, { name: '"%2FSam"' }];

describe('AggregateVersionRepo profile commands', () => {
  it.effect.each(refusals)(
    'rolls back writes and advances past a $name failure',
    ({ name, code }) =>
      Effect.gen(function* () {
        const red = yield* openTeam;
        const command = yield* materializeAggregate(red, {
          ...teamProps,
          mode: 'original',
          row: {
            ...admitted,
            ...aggregate,
            aggregateIndex: 1,
            payload: JSON.stringify({ name }),
          },
        });
        expect(command).toMatchObject({
          outcome: { _tag: 'Failure', failure: { code } },
          operations: [],
        });
        expect(red.select().from(profiles).all()).toEqual([]);
        expect(red.select().from(teamHead).get()).toMatchObject({
          aggregateIndex: 1,
        });
      }).pipe(Effect.provide(runtime)),
  );

  it.effect(
    'retries the same command when its program catches a failed query',
    () =>
      Effect.gen(function* () {
        const red = yield* openTeam;
        red.run(sql`ALTER TABLE ${profiles} RENAME TO unavailable`);
        const row = {
          ...admitted,
          ...aggregate,
          aggregateIndex: 1,
          payload: '{"name":"catch"}',
        };
        const failed = yield* materializeAggregate(red, {
          ...teamProps,
          mode: 'original',
          row,
        }).pipe(Effect.exit);
        expect(Exit.findErrorOption(failed)).toMatchObject({
          value: {
            code: 'drizzle-savepoint-failed',
            cause: expect.stringContaining('no such table'),
          },
        });
        expect(red.select().from(teamHead).get()).toBeUndefined();
        expect(red.select().from(aggregateVersionChainOutbox).all()).toEqual(
          [],
        );

        red.run(sql`ALTER TABLE unavailable RENAME TO ${profiles}`);
        const retried = yield* materializeAggregate(red, {
          ...teamProps,
          mode: 'original',
          row,
        });
        expect(retried?.outcome._tag).toBe('Success');
        expect(red.select().from(teamHead).get()).toMatchObject({
          aggregateIndex: 1,
        });
      }).pipe(Effect.provide(runtime)),
  );

  it.effect(
    'stops before the committed position when the second stored model write is corrupt',
    () =>
      Effect.gen(function* () {
        const source = yield* openTeam;
        const row = {
          ...admitted,
          ...aggregate,
          aggregateIndex: 1,
          payload: '{"name":"/Sam"}',
        };
        const original = yield* materializeAggregate(source, {
          ...teamProps,
          mode: 'original',
          row,
        });
        assert.isDefined(original);
        const restored = yield* openTeam;
        const failed = yield* materializeAggregate(restored, {
          ...teamProps,
          mode: 'replay',
          row: { ...row, outcome: original.outcome },
          retainedCommand: {
            ...original,
            operations: original.operations.map(operation =>
              operation.operationName === 'create' &&
              operation.operationIndex === 2
                ? {
                    ...operation,
                    body: JSON.stringify({ attributes: { name: 'invalid' } }),
                  }
                : operation,
            ),
          },
        }).pipe(Effect.exit);
        expect(Exit.findErrorOption(failed)).toMatchObject({
          value: { code: 'replay-current-applied-operation-invalid' },
        });
        expect(restored.select().from(profiles).all()).toEqual([]);
        expect(restored.select().from(teamHead).get()).toBeUndefined();
        expect(
          restored.select().from(aggregateVersionChainOutbox).all(),
        ).toEqual([]);
      }).pipe(Effect.provide(runtime)),
  );

  it.effect(
    'checks a rebuild but restores committed operations without encoding them',
    () =>
      Effect.gen(function* () {
        const red = yield* openTeam;
        const row = {
          ...admitted,
          ...aggregate,
          aggregateIndex: 1,
          payload: '{"name":"/Sam"}',
        };
        const original = yield* materializeAggregate(red, {
          ...teamProps,
          mode: 'original',
          row,
        });
        assert.isDefined(original);
        expect(encode).toHaveBeenCalledTimes(2);
        expect(original.operations).toMatchObject(expectedOperations);
        expect(
          red.select().from(profiles).orderBy(profiles.id).all(),
        ).toMatchObject(expectedProfiles);

        encode.mockReturnValue('changed');
        const finalized = { ...row, outcome: original.outcome };
        const rebuilt = yield* openTeam;
        const replayed = yield* materializeAggregate(rebuilt, {
          ...teamProps,
          key: { ...teamProps.key, aggregateVersion: 2 },
          aggregateRelease: rebuiltTeam,
          mode: 'replay',
          row: finalized,
          retainedCommand: null,
        });
        expect(replayed).toMatchObject({
          outcome: {
            _tag: 'Failure',
            failure: { code: 'operation-json-codec-invalid' },
          },
          operations: [],
        });
        expect(encode).toHaveBeenCalledTimes(3);
        expect(rebuilt.select().from(profiles).all()).toEqual([]);
        expect(rebuilt.select().from(teamHead).get()).toMatchObject({
          aggregateIndex: 1,
        });

        const restored = yield* openTeam;
        yield* materializeAggregate(restored, {
          ...teamProps,
          mode: 'replay',
          row: finalized,
          retainedCommand: original,
        });
        expect(encode).toHaveBeenCalledTimes(3);
        expect(
          restored.select().from(profiles).orderBy(profiles.id).all(),
        ).toMatchObject(expectedProfiles);
      }).pipe(Effect.provide(runtime)),
  );
});

describe('ServiceVersionRepo profile commands', () => {
  it.effect.each(refusals)(
    'rolls back writes and advances past a $name failure',
    ({ name, code }) =>
      Effect.gen(function* () {
        const users = yield* openUsers;
        const command = yield* materializeService(users, {
          ...usersProps,
          mode: 'original',
          row: {
            ...admitted,
            ...service,
            serviceIndex: 1,
            payload: JSON.stringify({ name }),
          },
        });
        expect(command).toMatchObject({
          outcome: { _tag: 'Failure', failure: { code } },
          operations: [],
        });
        expect(users.select().from(profiles).all()).toEqual([]);
        expect(users.select().from(usersHead).get()).toMatchObject({
          serviceIndex: 1,
        });
      }).pipe(Effect.provide(runtime)),
  );

  it.effect(
    'keeps the original read failure when the extension replaces a corrupt row error',
    () =>
      Effect.gen(function* () {
        const users = yield* openUsers;
        const corrupt = {
          id: 'pro_old',
          name: '"%"',
          createdAt: new Date(0),
          updatedAt: new Date(0),
        } as const;
        users.insert(profiles).values(corrupt).run();
        const failed = yield* materializeService(users, {
          ...usersProps,
          mode: 'original',
          row: {
            ...admitted,
            ...service,
            serviceIndex: 1,
            payload: '{"name":"replace"}',
          },
        }).pipe(Effect.exit);
        expect(Exit.findErrorOption(failed)).toMatchObject({
          value: {
            code: 'drizzle-savepoint-failed',
            cause: expect.not.stringContaining('replacement'),
          },
        });
        expect(users.select().from(usersHead).get()).toBeUndefined();
        expect(users.select().from(serviceVersionChainOutbox).all()).toEqual(
          [],
        );
        expect(users.select().from(profiles).all()).toEqual([corrupt]);
      }).pipe(Effect.provide(runtime)),
  );

  it.effect(
    'stops before the committed position when the second stored model write is corrupt',
    () =>
      Effect.gen(function* () {
        const source = yield* openUsers;
        const original = yield* materializeService(source, {
          ...usersProps,
          mode: 'original',
          row: {
            ...admitted,
            ...service,
            serviceIndex: 1,
            payload: '{"name":"/Sam"}',
          },
        });
        assert.isDefined(original);
        const {
          operations: _operations,
          dispositionChainHash: _hash,
          ...row
        } = original;
        const restored = yield* openUsers;
        const failed = yield* materializeService(restored, {
          ...usersProps,
          mode: 'replay',
          row,
          retainedCommand: {
            ...original,
            operations: original.operations.map(operation =>
              operation.operationName === 'create' &&
              operation.operationIndex === 2
                ? {
                    ...operation,
                    body: JSON.stringify({ attributes: { name: 'invalid' } }),
                  }
                : operation,
            ),
          },
        }).pipe(Effect.exit);
        expect(Exit.findErrorOption(failed)).toMatchObject({
          value: { code: 'replay-current-applied-operation-invalid' },
        });
        expect(restored.select().from(profiles).all()).toEqual([]);
        expect(restored.select().from(usersHead).get()).toBeUndefined();
        expect(restored.select().from(serviceVersionChainOutbox).all()).toEqual(
          [],
        );
      }).pipe(Effect.provide(runtime)),
  );

  it.effect(
    'checks a rebuild but restores committed operations without encoding them',
    () =>
      Effect.gen(function* () {
        const users = yield* openUsers;
        const original = yield* materializeService(users, {
          ...usersProps,
          mode: 'original',
          row: {
            ...admitted,
            ...service,
            serviceIndex: 1,
            payload: '{"name":"/Sam"}',
          },
        });
        assert.isDefined(original);
        const {
          operations: _operations,
          dispositionChainHash: _hash,
          ...row
        } = original;
        expect(encode).toHaveBeenCalledTimes(2);
        expect(original.operations).toMatchObject(expectedOperations);
        expect(
          users.select().from(profiles).orderBy(profiles.id).all(),
        ).toMatchObject(expectedProfiles);

        encode.mockReturnValue('changed');
        const rebuilt = yield* openUsers;
        const replayed = yield* materializeService(rebuilt, {
          ...usersProps,
          key: { ...usersProps.key, serviceVersion: 2 },
          serviceRelease: rebuiltUsers,
          mode: 'replay',
          row,
          retainedCommand: null,
        });
        expect(replayed).toMatchObject({
          outcome: {
            _tag: 'Failure',
            failure: { code: 'operation-json-codec-invalid' },
          },
          operations: [],
        });
        expect(encode).toHaveBeenCalledTimes(3);
        expect(rebuilt.select().from(profiles).all()).toEqual([]);
        expect(rebuilt.select().from(usersHead).get()).toMatchObject({
          serviceIndex: 1,
        });

        const restored = yield* openUsers;
        yield* materializeService(restored, {
          ...usersProps,
          mode: 'replay',
          row,
          retainedCommand: original,
        });
        expect(encode).toHaveBeenCalledTimes(3);
        expect(
          restored.select().from(profiles).orderBy(profiles.id).all(),
        ).toMatchObject(expectedProfiles);
      }).pipe(Effect.provide(runtime)),
  );
});
