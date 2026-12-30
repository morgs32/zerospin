import { expect, it } from '@effect/vitest';
import {
  applyDeferredOperationTx,
  applyOperationTx,
} from '@zerospin/core/contracts/applyOperationTx';
import { encodeOperation } from '@zerospin/core/contracts/encodeOperation';
import { prepareReplayAppliedOperation } from '@zerospin/core/contracts/prepareReplayAppliedOperation';
import { makeResourceDbConfig } from '@zerospin/core/drizzle/make/makeDbConfig/makeDbConfig';
import { makeTx } from '@zerospin/core/drizzle/make/makeTx';
import { defineModel } from '@zerospin/core/models/defineModel';
import { encodeInverseOperation } from '@zerospin/core/models/encodeInverseOperation';
import { encodeRowAsResource } from '@zerospin/core/models/encodeRowAsResource';
import { makeModel } from '@zerospin/core/models/make/makeModel';
import { makeNodeOptimisticView } from '@zerospin/core/Node/makeNodeOptimisticView';
import { openHarnessDb } from '@zerospin/core/testing/systemHarness/openHarnessDb';
import { primitives } from '@zerospin/shapes';
import * as Context from 'effect/Context';
import * as Effect from 'effect/Effect';
import * as Schema from 'effect/Schema';
import * as SchemaGetter from 'effect/SchemaGetter';

import { openMemory } from '../../../tests/support/openTestDb.ts';

const appliedAt = new Date('2026-10-10T12:00:00Z');
const resourceId = 'pro_jo';

function makeProfile(
  encode: (value: string) => string,
  decode: (value: string) => string = decodeURIComponent,
) {
  return makeModel({
    definition: defineModel({ name: 'profile', abbreviation: 'pro' }),
    version: 1,
    attributes: {
      name: primitives.json({
        schema: Schema.String.pipe(
          Schema.decodeTo(Schema.String, {
            encode: SchemaGetter.transform(encode),
            decode: SchemaGetter.transform(decode),
          }),
          Schema.overrideToEquivalence(() => () => true),
        ),
      }),
      birthday: primitives.date(),
    },
    indexes: [],
  });
}

it.effect.each([
  {
    reason: 'lossy despite permissive equality',
    encode: (name: string) => name.toLowerCase(),
  },
  { reason: 'throwing on decode', encode: () => '%' },
  {
    reason: 'throwing on encode',
    encode: () => {
      throw new Error('bad encoder');
    },
  },
])('refuses an authored codec before writing ($reason)', ({ encode }) =>
  Effect.gen(function* () {
    const profile = makeProfile(encode);
    const db = yield* openHarnessDb(
      makeResourceDbConfig({ models: { profile } }),
    );
    const failure = yield* Effect.flip(
      makeTx('createProfile')(function* (tx) {
        const operation = yield* profile.operations.create.make({
          resourceId,
          attributes: { name: '/Jo', birthday: appliedAt },
        });
        return yield* applyOperationTx({ tx, operation, appliedAt });
      })(db),
    );
    expect(failure.code).toBe('operation-json-codec-invalid');
    expect(db.select().from(profile.drizzleSchema).all()).toEqual([]);
  }),
);

it.effect(
  'shares one checked encoding between SQL and retained create and update bodies',
  () =>
    Effect.gen(function* () {
      const names: string[] = [];
      const profile = makeProfile(name => {
        names.push(name);
        return encodeURIComponent(name);
      });
      const db = yield* openHarnessDb(
        makeResourceDbConfig({ models: { profile } }),
      );
      yield* makeTx('saveProfiles')(function* (tx) {
        const create = yield* profile.operations.create.make({
          resourceId,
          attributes: { name: '/Jo', birthday: appliedAt },
        });
        const update = yield* profile.operations.update.make({
          resourceId,
          attributes: { name: '/Sam' },
        });
        const masked = yield* profile.operations.update.make({
          resourceId,
          attributes: { name: 'masked', birthday: appliedAt },
          mask: ['birthday'],
        });
        for (const [operationIndex, operation] of [
          create,
          update,
          masked,
        ].entries()) {
          const applied = yield* applyOperationTx({ tx, operation, appliedAt });
          const retained = yield* encodeOperation({
            commandId: 'cmd_save',
            operationIndex,
            operation: applied,
          });
          const name = operationIndex === 0 ? '"%2FJo"' : '"%2FSam"';
          expect(tx.select().from(profile.drizzleSchema).get()).toMatchObject({
            name,
          });
          expect(JSON.parse(retained.body).attributes).toEqual(
            [
              { name, birthday: appliedAt.toISOString() },
              { name },
              { birthday: appliedAt.toISOString() },
            ][operationIndex],
          );
        }
      })(db);
      expect(names).toEqual(['/Jo', '/Sam']);
    }),
);

it.effect(
  'restores committed output and projects changes with the existing encoding',
  () =>
    Effect.gen(function* () {
      const decoded: string[] = [];
      const profile = makeProfile(
        () => {
          throw new Error('unexpected re-encode');
        },
        value => {
          decoded.push(value);
          return decodeURIComponent(value);
        },
      );
      const controller = { models: { profile } };
      const db = yield* openHarnessDb(makeResourceDbConfig(controller));
      const retained = {
        modelName: 'profile',
        modelVersion: 1,
        resourceId,
        operationName: 'create',
        body: JSON.stringify({
          attributes: { name: '"%2FJo"', birthday: appliedAt },
        }),
      } as const;
      yield* makeTx('restoreProfiles')(function* (tx) {
        const created = yield* prepareReplayAppliedOperation({
          controller,
          operation: retained,
        });
        yield* applyOperationTx({ tx, operation: created, appliedAt });
        expect(tx.select().from(profile.drizzleSchema).get()).toMatchObject({
          name: '"%2FJo"',
          birthday: appliedAt,
        });
        const updated = yield* prepareReplayAppliedOperation({
          controller,
          operation: {
            ...retained,
            operationName: 'update',
            body: JSON.stringify({ attributes: { name: '"%2FSam"' } }),
          },
        });
        yield* applyDeferredOperationTx({ tx, operation: updated, appliedAt });
        expect(tx.select().from(profile.drizzleSchema).get()).toMatchObject({
          name: '"%2FSam"',
        });
      })(db);
      // Each forward body is decoded once. The update also reads Jo's preimage.
      expect(decoded).toEqual(['%2FJo', '%2FSam', '%2FJo']);
      const invalid = yield* Effect.flip(
        prepareReplayAppliedOperation({
          controller,
          operation: {
            ...retained,
            body: JSON.stringify({
              attributes: { name: 'invalid', birthday: appliedAt },
            }),
          },
        }),
      );
      expect(invalid.code).toBe('replay-current-applied-operation-invalid');
    }),
);

it('preserves the snapshot through optimistic edits and undo', async () => {
  const profile = makeProfile(name => {
    if (name !== '/Sam') throw new Error('unexpected re-encode');
    return encodeURIComponent(name);
  });
  const view = await makeNodeOptimisticView({
    sessionDefinition: { models: { profile } },
    openMemory,
    runSync: Effect.runSyncWith(Context.makeUnsafe<unknown>(new Map())),
    replay: (tx, command) =>
      Effect.gen(function* () {
        const operation =
          command.pushIndex === 1
            ? yield* profile.operations.update.make({
                resourceId,
                attributes: { name: '/Sam' },
              })
            : yield* profile.operations.delete.make({ resourceId });
        const applied = yield* applyOperationTx({ tx, operation, appliedAt });
        return [yield* encodeInverseOperation({ operation: applied })];
      }),
  });
  try {
    const original = {
      modelName: 'profile',
      version: 1,
      id: resourceId,
      birthday: appliedAt,
      createdAt: appliedAt,
      updatedAt: appliedAt,
      name: '"%2FJo"',
    };
    view.rebuild([original], []);
    expect(view.append({ pushIndex: 1 }).upserted).toEqual([
      { ...original, name: '"%2FSam"' },
    ]);
    view.append({ pushIndex: 2 });
    expect(view.snapshot()).toEqual([]);
    expect(view.reconcile([], new Set([1, 2])).upserted).toEqual([original]);
    expect(view.snapshot()).toEqual([original]);
  } finally {
    view.close();
  }
});

it.effect('rejects a lossy authored seed before installing a resource', () =>
  Effect.gen(function* () {
    const profile = makeProfile(name => name.toLowerCase());
    const failure = yield* Effect.flip(
      encodeRowAsResource(profile, {
        id: resourceId,
        name: '/Jo',
        birthday: appliedAt,
        createdAt: appliedAt,
        updatedAt: appliedAt,
      }),
    );
    expect(failure.code).toBe('operation-json-codec-invalid');
  }),
);
