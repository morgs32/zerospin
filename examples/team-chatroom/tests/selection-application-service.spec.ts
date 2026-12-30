import { assert, describe, expect, it } from '@effect/vitest';
import { makeResourceDbConfig } from '@zerospin/core/drizzle/make/makeDbConfig/makeDbConfig';
import { makeQueryDbVersion } from '@zerospin/core/models/make/makeQueryDbVersion';
import { executeQuerySelection } from '@zerospin/core/models/reads/executeQuerySelection';
import type { IAnyModels } from '@zerospin/core/models/types';
import { makeConfig } from '@zerospin/core/system/make/makeConfig';
import { getAggregateSelectionSubscriptions } from '@zerospin/core/system/selectionSubscriptions';
import { openHarnessDb } from '@zerospin/core/testing/systemHarness/openHarnessDb';
import { makeSystem, makeSystemSpec } from '@zerospin/sdk/server';
import * as Effect from 'effect/Effect';
import { identity } from 'effect/Function';
import * as Layer from 'effect/Layer';
import { afterAll, vi } from 'vitest';

/* oxlint-disable eslint/no-restricted-imports -- Drive ServiceChain and ServiceVersionRepo with the Team release. */
import { materializeCommandTx } from '../../../packages/owner-release-worker/src/ServiceVersionRepo/materializeCommandTx.ts';
import { readPage } from '../../../packages/owner-release-worker/src/ServiceVersionRepo/readPage.ts';
import { ServiceVersionChains } from '../../../packages/system-worker/src/repoServices/ServiceVersionChains.ts';
import { importBranchPage } from '../../../packages/system-worker/src/resourceBranch/importBranchPage.ts';
import { admitAggregateSelection } from '../../../packages/system-worker/src/ServiceChain/admitAggregateSelection.ts';
import { admitDirectServiceCommandTx } from '../../../packages/system-worker/src/ServiceChain/admitDirectServiceCommandTx.ts';
import { applyAggregateSelectionBatch } from '../../../packages/system-worker/src/ServiceChain/applyAggregateSelection.ts';
import { readServiceCommandOccurrence } from '../../../packages/system-worker/src/ServiceChain/readServiceCommandOccurrence.ts';
import { serviceChainDbConfig } from '../../../packages/system-worker/src/ServiceChain/serviceChainDbConfig.ts';
import { serviceVersionRepoDbConfig } from '../../../packages/system-worker/src/ServiceVersionRepo/serviceVersionRepoDbConfig.ts';
/* oxlint-enable eslint/no-restricted-imports */

import { directoryTeamV2 } from './selection/directoryTeamV2.ts';
import { directoryUsers } from './selection/directoryUsersV1.ts';
import { directoryUsersV2 } from './selection/directoryUsersV2.ts';
import { selectionExecution } from './selection/selectionExecution.ts';

vi.mock('cloudflare:workers', () => ({ env: {} }));

const system = makeSystem({
  name: 'chatroom',
  aggregates: { team: { releases: { 2: directoryTeamV2 } } },
  services: { users: { releases: { 1: directoryUsers, 2: directoryUsersV2 } } },
});
const { managedRuntime } = makeConfig({ system });
afterAll(() => managedRuntime.dispose());
const registered = makeSystemSpec({ system });
const source = {
  systemId: system.name,
  aggregateName: 'team',
  aggregateId: 'red',
  aggregateVersion: 2,
};
const key = { systemId: system.name, serviceName: 'users' };
const current = { ...key, serviceVersion: 1 };
const { membership, teamInvitation } = directoryUsers.subscriptions.directory;
const query = makeQueryDbVersion({ models: directoryUsers.models });
const models: IAnyModels = directoryUsers.models;
const openUsers = openHarnessDb(
  makeResourceDbConfig({
    models,
    otherTables: serviceVersionRepoDbConfig.tables,
  }),
);
const member = {
  modelName: 'membership',
  version: 1,
  id: 'mem_alice',
  userId: 'alice',
  createdAt: new Date(0),
  updatedAt: new Date(0),
};
const invitation = {
  modelName: 'teamInvitation',
  version: 1,
  id: 'inv_bob',
  requestedByUserId: 'alice',
  responseActionId: null,
  targetEmail: null,
  targetUserId: 'bob',
  role: 'member',
  status: 'pending',
  expiresAt: 100,
  respondedByUserId: null,
  createdAt: new Date(0),
  updatedAt: new Date(0),
};

describe('Users directory history', () => {
  it.effect(
    'applies one multi-model command per input and replays a read at its original position after branching',
    () =>
      Effect.gen(function* () {
        const db = yield* openHarnessDb(serviceChainDbConfig);
        const [binding] = getAggregateSelectionSubscriptions(
          registered,
          source,
        );
        assert.isDefined(binding);
        const admission = { db, registered, key, commitWithRecovery: identity };
        yield* admitAggregateSelection({
          ...admission,
          delivery: {
            source,
            binding,
            input: {
              _tag: 'Initial',
              sourceIndex: 7,
              changes: { upserted: [invitation, member], deleted: [] },
            },
          },
        });
        yield* admitDirectServiceCommandTx(
          db,
          {
            key,
            command: {
              serviceName: 'users',
              serviceVersion: 1,
              kind: 'actor',
              origin: 'system',
              actorName: 'system',
              actorVersion: 1,
              commandName: 'readInvitation',
              contractVersion: 1,
              payload: '{}',
            },
          },
          registered,
        );
        yield* admitAggregateSelection({
          ...admission,
          delivery: {
            source,
            binding,
            input: {
              _tag: 'Delta',
              previousSourceIndex: 7,
              sourceIndex: 9,
              changes: {
                upserted: [
                  {
                    ...invitation,
                    status: 'revoked',
                    updatedAt: new Date(120),
                  },
                ],
                deleted: [{ modelName: member.modelName, id: member.id }],
              },
            },
          },
        });
        const { commands, selectionAssignments } = serviceChainDbConfig.schema;
        expect(
          db
            .select()
            .from(selectionAssignments)
            .orderBy(selectionAssignments.sourceIndex)
            .all(),
        ).toMatchObject([
          { sourceIndex: 7, destinationIndex: 1 },
          { sourceIndex: 9, destinationIndex: 3 },
        ]);
        const original = yield* openUsers;
        const inherited = yield* openUsers;
        const history = db
          .select()
          .from(commands)
          .orderBy(commands.serviceIndex)
          .all();
        expect(history).toHaveLength(3);
        const executed = [];
        for (const command of history) {
          const row = readServiceCommandOccurrence(command, key);
          const result = yield* materializeCommandTx(original, {
            row,
            key: current,
            mode: 'original',
            commitWithRecovery: identity,
            serviceRelease: directoryUsers,
          });
          assert.isDefined(result);
          expect(result.outcome._tag).toBe('Success');
          if (row.serviceIndex === 1) {
            importBranchPage(
              inherited,
              directoryUsersV2.models,
              null,
              readPage(original, directoryUsers, null),
              serviceVersionRepoDbConfig.schema.materializationHead
                .serviceIndex,
            );
            expect(
              yield* executeQuerySelection({
                db: inherited,
                models,
                selection: query.findMany(membership),
              }),
            ).toEqual([{ aggregateId: 'red', resource: member }]);
            expect(
              yield* executeQuerySelection({
                db: inherited,
                models,
                selection: query.findMany(teamInvitation),
              }),
            ).toEqual([{ aggregateId: 'red', resource: invitation }]);
            expect(
              yield* executeQuerySelection({
                db: inherited,
                models,
                selection: query.findFirst(teamInvitation, {
                  where: teamInvitation.whereSource({
                    aggregateId: 'red',
                    id: 'inv_bob',
                  }),
                  columns: { id: true },
                }),
              }),
            ).toEqual({ id: 'inv_bob' });
          } else {
            executed.push(result);
          }
        }
        expect(
          original.select().from(teamInvitation.drizzleSchema).all(),
        ).toMatchObject([{ status: 'revoked' }]);
        expect(original.select().from(membership.drizzleSchema).all()).toEqual(
          [],
        );
        for (const row of executed) {
          const replayed = yield* materializeCommandTx(inherited, {
            key: { ...key, serviceVersion: 2 },
            mode: 'replay',
            row,
            retainedCommand: null,
            commitWithRecovery: identity,
            serviceRelease: directoryUsersV2,
          });
          assert.isDefined(replayed);
          if (row.serviceIndex === 2) {
            expect(row.outcome).toEqual({
              _tag: 'Success',
              success: 'pending',
              finalizedAt: expect.any(Date),
            });
            expect(replayed.outcome).toEqual(row.outcome);
          }
          expect(replayed.outcome._tag).toBe('Success');
        }
        expect(
          yield* executeQuerySelection({
            db: inherited,
            models,
            selection: query.findMany(teamInvitation),
          }),
        ).toEqual([
          {
            aggregateId: 'red',
            resource: {
              ...invitation,
              status: 'revoked',
              updatedAt: new Date(120),
            },
          },
        ]);
        expect(inherited.select().from(membership.drizzleSchema).all()).toEqual(
          [],
        );
      }).pipe(
        Effect.provideService(ServiceVersionChains, {
          getRepo: () => Effect.die('Unexpected compacted history read'),
        }),
        Effect.provide(Layer.effectContext(managedRuntime.contextEffect)),
      ),
  );

  it.effect(
    'applies an add and removal in one batch as two visible Users commits',
    () =>
      Effect.gen(function* () {
        const db = yield* openHarnessDb(serviceChainDbConfig);
        const users = yield* openUsers;
        const [binding] = getAggregateSelectionSubscriptions(
          registered,
          source,
        );
        assert.isDefined(binding);
        const visible: unknown[] = [];
        const { executeCommandOutbox, applied } = selectionExecution({
          db,
          repo: users,
          key,
          serviceRelease: directoryUsers,
          managedRuntime,
          afterApply: executeQuerySelection({
            db: users,
            models,
            selection: query.findMany(teamInvitation),
          }).pipe(Effect.map(offers => void visible.push(offers))),
        });
        const request = {
          db,
          key,
          registered,
          commitWithRecovery: identity,
          executeCommandOutbox,
        };
        yield* applyAggregateSelectionBatch({
          ...request,
          delivery: {
            source,
            binding,
            inputs: [
              {
                _tag: 'Initial',
                sourceIndex: 0,
                changes: { upserted: [], deleted: [] },
              },
            ],
          },
        });
        const delivery = {
          source,
          binding,
          inputs: [
            {
              _tag: 'Delta',
              previousSourceIndex: 0,
              sourceIndex: 7,
              changes: { upserted: [invitation], deleted: [] },
            },
            {
              _tag: 'Delta',
              previousSourceIndex: 7,
              sourceIndex: 9,
              changes: {
                upserted: [],
                deleted: [
                  { modelName: invitation.modelName, id: invitation.id },
                ],
              },
            },
          ],
        } as const;
        const assignments = yield* applyAggregateSelectionBatch({
          ...request,
          delivery,
        });
        expect(assignments).toMatchObject([
          {
            sourceIndex: 7,
            destinationIndex: 2,
            id: applied[1]!.id,
            applied: true,
          },
          {
            sourceIndex: 9,
            destinationIndex: 3,
            id: applied[2]!.id,
            applied: true,
          },
        ]);
        expect(applied[1]!.id).not.toBe(applied[2]!.id);

        // The sender can lose the entire reply after both applications commit.
        expect(
          yield* applyAggregateSelectionBatch({ ...request, delivery }),
        ).toEqual(assignments);
        expect(visible).toEqual([
          [],
          [{ aggregateId: 'red', resource: invitation }],
          [],
        ]);
        expect(applied).toHaveLength(3);
      }).pipe(
        Effect.provideService(ServiceVersionChains, {
          getRepo: () => Effect.die('Unexpected compacted history read'),
        }),
      ),
  );

  it.effect('rolls back the whole selection if a later insert conflicts', () =>
    Effect.gen(function* () {
      const db = yield* openHarnessDb(serviceChainDbConfig);
      const [binding] = getAggregateSelectionSubscriptions(registered, source);
      assert.isDefined(binding);
      // The two creates for Alice contend for one ID after the invitation write.
      const assignment = yield* admitAggregateSelection({
        db,
        key,
        registered,
        commitWithRecovery: identity,
        delivery: {
          source,
          binding,
          input: {
            _tag: 'Initial',
            sourceIndex: 7,
            changes: {
              upserted: [invitation, member, member],
              deleted: [],
            },
          },
        },
      });
      const admitted = db
        .select()
        .from(serviceChainDbConfig.schema.commands)
        .get();
      assert.isDefined(admitted);
      const users = yield* openUsers;
      const result = yield* materializeCommandTx(users, {
        key: current,
        serviceRelease: directoryUsers,
        mode: 'original',
        commitWithRecovery: identity,
        row: readServiceCommandOccurrence(admitted, key),
      });
      expect(result).toMatchObject({
        id: assignment.id,
        serviceIndex: assignment.destinationIndex,
        operations: [],
        outcome: {
          _tag: 'Failure',
          finalizedAt: expect.any(Date),
          failure: {
            code: 'operation-unique-conflict',
            extra: {
              modelName: 'directory_membership',
              operationName: 'create',
            },
          },
        },
      });
      expect(users.select().from(membership.drizzleSchema).all()).toEqual([]);
      expect(users.select().from(teamInvitation.drizzleSchema).all()).toEqual(
        [],
      );
    }).pipe(
      Effect.provideService(ServiceVersionChains, {
        getRepo: () => Effect.die('Unexpected compacted history read'),
      }),
      Effect.provide(Layer.effectContext(managedRuntime.contextEffect)),
    ),
  );
});
