import { assert, describe, expect, it } from '@effect/vitest';
import { authorizeActor } from '@zerospin/core/actor/authorizeActor';
import { makeResourceDbConfig } from '@zerospin/core/drizzle/make/makeDbConfig/makeDbConfig';
import type { IAnyModels } from '@zerospin/core/models/types';
import { makeConfig } from '@zerospin/core/system/make/makeConfig';
import { getServiceSelectionSubscriptions } from '@zerospin/core/system/selectionSubscriptions';
import { openHarnessDb } from '@zerospin/core/testing/systemHarness/openHarnessDb';
import {
  makeSystem,
  makeSystemSpec,
  upgradeAggregate,
} from '@zerospin/sdk/server';
import {
  admitDirectAggregateCommandTx,
  aggregateChainDbConfig,
  aggregateVersionRepoDbConfig,
  materializeCommandTx,
  readAdmittedAggregateCommand,
} from '@zerospin/system-worker/nativeAggregateSystem';
import { AggregateVersionChains } from '@zerospin/system-worker/repoServices/AggregateVersionChains';
import { sql } from 'drizzle-orm';
import * as Effect from 'effect/Effect';
import * as Exit from 'effect/Exit';
import { identity } from 'effect/Function';
import * as Layer from 'effect/Layer';
import { afterAll, vi } from 'vitest';

/* oxlint-disable eslint/no-restricted-imports -- Drive AggregateChain and AggregateVersionRepo with the same admitted command. */
import { admitServiceSelection } from '../../../packages/system-worker/src/AggregateChain/admitServiceSelection.ts';
import { membershipV1 } from '../src/zerospin/models/membershipV1.ts';
import { messageV1 } from '../src/zerospin/models/messageV1.ts';
/* oxlint-enable eslint/no-restricted-imports */

import { exposed as profile } from './selection/exposedProfileV1.ts';
import { organization } from './selection/organizationV1.ts';
import { rebuiltOrganizationV2 } from './selection/rebuiltOrganizationV2.ts';
import { profileSystem } from './selectionFixtures.ts';

vi.mock('cloudflare:workers', () => ({ env: {} }));

const system = makeSystem({
  name: profileSystem.name,
  services: profileSystem.services,
  aggregates: {
    organization: { releases: { 1: organization, 2: rebuiltOrganizationV2 } },
  },
});
const { managedRuntime } = makeConfig({ system });
afterAll(() => managedRuntime.dispose());

const key = {
  systemId: system.name,
  aggregateName: 'organization',
  aggregateId: 'acme',
};
const registered = makeSystemSpec({ system });
const address = { ...key, aggregateVersion: 1 };
const source = {
  systemId: key.systemId,
  serviceName: 'users',
  serviceVersion: 1,
};
const { commandProgress, commands } = aggregateChainDbConfig.schema;
const models: IAnyModels = organization.models;
const open = openHarnessDb(
  makeResourceDbConfig({
    ...organization,
    models,
    otherTables: aggregateVersionRepoDbConfig.tables,
  }),
);
const openHistory = Effect.fn('openHistory')(function* (index: number) {
  const chain = yield* openHarnessDb(aggregateChainDbConfig);
  const [binding] = getServiceSelectionSubscriptions(registered, address);
  assert.isDefined(binding);
  chain
    .insert(commandProgress)
    .values({
      singleton: 1,
      aggregateName: key.aggregateName,
      admittedThroughIndex: index,
      lastUuidV7: null,
      finalizedThroughIndex: index,
      compactedThroughIndex: index,
    })
    .run();
  return {
    chain,
    binding,
    admission: { db: chain, key, registered, commitWithRecovery: identity },
  };
});

describe('Organization profile history', () => {
  it.effect(
    'keeps the checkpoint before a required update that cannot apply',
    () =>
      Effect.gen(function* () {
        const { chain, binding, admission } = yield* openHistory(0);
        const jo = {
          modelName: 'profile',
          version: 1,
          id: 'pro_jo',
          username: '@jo',
          createdAt: new Date(0),
          updatedAt: new Date(0),
        };
        yield* admitServiceSelection({
          ...admission,
          delivery: {
            source,
            binding,
            input: {
              _tag: 'Initial',
              sourceIndex: 7,
              changes: { upserted: [jo], deleted: [] },
            },
          },
        });
        const admitted = chain.select().from(commands).get();
        assert.isDefined(admitted);

        // An update from a different publisher release consumes its position
        // even when the application's own services cannot start.
        const privateRow = readAdmittedAggregateCommand(admitted, key);
        assert(privateRow.origin === 'subscription');
        const independent = yield* open;
        const ignored = yield* materializeCommandTx(independent, {
          key: { ...key, aggregateVersion: 2 },
          aggregateRelease: upgradeAggregate({
            branchFrom: organization,
            version: 2,
            layer: Layer.effectDiscard(
              Effect.die('Authored Layer acquired for subscription'),
            ),
          }),
          mode: 'replay',
          retainedCommand: null,
          commitWithRecovery: identity,
          row: { ...privateRow, publisherVersion: 2 },
        });
        expect(ignored).toMatchObject({
          aggregateIndex: 1,
          operations: [],
          outcome: { _tag: 'Success' },
        });
        expect(
          independent
            .select()
            .from(aggregateVersionRepoDbConfig.schema.materializationHead)
            .get(),
        ).toMatchObject({ aggregateIndex: 1 });

        const db = yield* open;
        db.run(sql`CREATE TRIGGER refuse_profile BEFORE INSERT ON profile
          BEGIN SELECT RAISE(ABORT, 'UNIQUE constraint failed: profile.id'); END`);
        const exit = yield* materializeCommandTx(db, {
          key: address,
          aggregateRelease: organization,
          mode: 'replay',
          retainedCommand: null,
          commitWithRecovery: identity,
          row: readAdmittedAggregateCommand(admitted, key),
        }).pipe(Effect.exit);
        expect(Exit.findErrorOption(exit)).toMatchObject({
          value: { code: 'operation-unique-conflict' },
        });
        const { materializationHead, aggregateVersionChainOutbox } =
          aggregateVersionRepoDbConfig.schema;
        expect(db.select().from(materializationHead).get()).toBeUndefined();
        expect(db.select().from(aggregateVersionChainOutbox).all()).toEqual([]);
        expect(db.select().from(profile.drizzleSchema).all()).toEqual([]);
      }).pipe(
        Effect.provide(Layer.effectContext(managedRuntime.contextEffect)),
      ),
  );

  it.effect(
    'requires Jo’s profile at the send position and restores only her successful message',
    () =>
      Effect.gen(function* () {
        const { chain, binding, admission } = yield* openHistory(39);
        yield* admitServiceSelection({
          ...admission,
          delivery: {
            source,
            binding,
            input: {
              _tag: 'Initial',
              sourceIndex: 0,
              changes: { upserted: [], deleted: [] },
            },
          },
        });
        // Alice's profile arrives first. Only Jo's own profile can let her send.
        for (const [sourceIndex, userId, messageId] of [
          [4, 'alice', 'msg_first'],
          [5, 'jo', 'msg_second'],
        ] as const) {
          yield* admitServiceSelection({
            ...admission,
            delivery: {
              source,
              binding,
              input: {
                _tag: 'Delta',
                sourceIndex,
                previousSourceIndex: sourceIndex === 4 ? 0 : 4,
                changes: {
                  upserted: [
                    {
                      modelName: 'profile',
                      version: 1,
                      id: `pro_${userId}`,
                      username: `@${userId}`,
                      createdAt: new Date(10),
                      updatedAt: new Date(20),
                    },
                  ],
                  deleted: [],
                },
              },
            },
          });
          yield* admitDirectAggregateCommandTx(chain, {
            key,
            systemSpec: registered,
            command: {
              aggregateName: key.aggregateName,
              aggregateId: key.aggregateId,
              aggregateVersion: 1,
              origin: 'direct',
              actorName: 'member',
              actorVersion: 1,
              claims: { identity: { userId: 'jo' }, claims: {} },
              commandName: 'sendMessage',
              contractVersion: 1,
              payload: JSON.stringify({
                messageId,
                senderUserId: 'jo',
                body: 'Hello',
              }),
            },
          });
        }
        const original = yield* open;
        const replay = yield* open;
        const restored = yield* open;
        for (const db of [original, replay, restored]) {
          db.insert(aggregateVersionRepoDbConfig.schema.materializationHead)
            .values({
              singletonId: 1,
              aggregateIndex: 39,
              dispositionChainHash: 'a'.repeat(64),
            })
            .run();
          for (const userId of ['alice', 'jo']) {
            db.insert(membershipV1.drizzleSchema)
              .values(
                yield* membershipV1.table.encodeRow({
                  id: `mem_${userId}`,
                  userId,
                  createdAt: new Date(0),
                  updatedAt: new Date(0),
                }),
              )
              .run();
          }
        }
        const policy = {
          db: original,
          release: organization,
          actor: organization.actors.member,
          aggregateId: key.aggregateId,
          readAggregateApi: () => Effect.die('Unexpected remote read'),
        };
        expect(
          yield* authorizeActor({
            ...policy,
            facts: { identity: { userId: 'stranger' }, claims: {} },
          }),
        ).toEqual({ _tag: 'ActorAccessDenied' });
        const history = chain
          .select()
          .from(commands)
          .orderBy(commands.aggregateIndex)
          .all();
        expect(history.map(row => row.aggregateIndex)).toEqual([
          40, 41, 42, 43, 44,
        ]);
        for (const command of history) {
          const admitted = readAdmittedAggregateCommand(command, key);
          const row =
            'claims' in admitted
              ? {
                  ...admitted,
                  actorAccess: yield* authorizeActor({
                    ...policy,
                    facts: admitted.claims,
                  }),
                }
              : admitted;
          const executed = yield* materializeCommandTx(original, {
            key: address,
            aggregateRelease: organization,
            ...(row.origin === 'subscription'
              ? { mode: 'replay' as const, retainedCommand: null }
              : { mode: 'original' as const }),
            commitWithRecovery: identity,
            row,
          });
          assert.isDefined(executed);
          if (row.aggregateIndex === 42) {
            assert('actorAccess' in executed);
            expect(executed.actorAccess?._tag).toBe('Authorized');
            expect(executed.outcome).toMatchObject({
              _tag: 'Failure',
              failure: { code: 'username-required' },
            });
            expect(executed.operations).toEqual([]);
          } else {
            expect(executed.outcome._tag).toBe('Success');
          }
          const finalized =
            row.origin === 'subscription'
              ? row
              : { ...row, outcome: executed.outcome };
          // A rebuild re-evaluates the guard at this position. Restoring
          // the original release applies its retained operations instead.
          const evaluated = yield* materializeCommandTx(replay, {
            key: { ...key, aggregateVersion: 2 },
            aggregateRelease: rebuiltOrganizationV2,
            mode: 'replay',
            commitWithRecovery: identity,
            row: finalized,
            retainedCommand: null,
          });
          expect(evaluated?.outcome).toEqual(executed.outcome);
          yield* materializeCommandTx(restored, {
            key: address,
            aggregateRelease: organization,
            mode: 'replay',
            commitWithRecovery: identity,
            row: finalized,
            retainedCommand: executed,
          });
          for (const db of [original, replay, restored]) {
            const selected = db
              .select()
              .from(profile.drizzleSchema)
              .orderBy(profile.drizzleSchema.id)
              .all();
            for (const row of selected) {
              expect(yield* profile.table.decodeRow(row)).toMatchObject({
                createdAt: new Date(10),
                updatedAt: new Date(20),
              });
            }
            expect(selected).toMatchObject([
              ...(row.aggregateIndex >= 41
                ? [{ id: 'pro_alice', username: '@alice' }]
                : []),
              ...(row.aggregateIndex >= 43
                ? [{ id: 'pro_jo', username: '@jo' }]
                : []),
            ]);
            expect(db.select().from(messageV1.drizzleSchema).all()).toEqual(
              row.aggregateIndex < 44
                ? []
                : [
                    {
                      id: 'msg_second',
                      senderUserId: 'jo',
                      body: 'Hello',
                      createdAt: expect.anything(),
                      updatedAt: expect.anything(),
                    },
                  ],
            );
          }
        }
      }).pipe(
        Effect.provideService(AggregateVersionChains, {
          getRepo: () => Effect.die('Unexpected compacted history read'),
        }),
        Effect.provide(Layer.effectContext(managedRuntime.contextEffect)),
      ),
  );
});
