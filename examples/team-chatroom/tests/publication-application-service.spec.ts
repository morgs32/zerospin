import { assert, describe, expect, it } from '@effect/vitest';
import { makeResourceDbConfig } from '@zerospin/core/drizzle/make/makeDbConfig/makeDbConfig';
import type { IAnyModels } from '@zerospin/core/models/types';
import { makeConfig } from '@zerospin/core/system/make/makeConfig';
import { getAggregateSelectionSubscriptions } from '@zerospin/core/system/selectionSubscriptions';
import { openHarnessDb } from '@zerospin/core/testing/systemHarness/openHarnessDb';
import {
  makeAggregate,
  makeSystem,
  makeSystemSpec,
  upgradeService,
} from '@zerospin/sdk/server';
import * as Effect from 'effect/Effect';
import { identity } from 'effect/Function';
import * as Layer from 'effect/Layer';
import { afterAll } from 'vitest';

/* oxlint-disable eslint/no-restricted-imports -- Drive ServiceChain and ServiceVersionRepo with the Team release. */
import { materializeCommandTx } from '../../../packages/owner-release-worker/src/ServiceVersionRepo/materializeCommandTx.ts';
import { readPage } from '../../../packages/owner-release-worker/src/ServiceVersionRepo/readPage.ts';
import { ServiceVersionChains } from '../../../packages/system-worker/src/repoServices/ServiceVersionChains.ts';
import { importBranchPage } from '../../../packages/system-worker/src/resourceBranch/importBranchPage.ts';
import { admitAggregateSelection } from '../../../packages/system-worker/src/ServiceChain/admitAggregateSelection.ts';
import { admitDirectServiceCommandTx } from '../../../packages/system-worker/src/ServiceChain/admitDirectServiceCommandTx.ts';
import { readServiceCommandOccurrence } from '../../../packages/system-worker/src/ServiceChain/readServiceCommandOccurrence.ts';
import { serviceChainDbConfig } from '../../../packages/system-worker/src/ServiceChain/serviceChainDbConfig.ts';
import { serviceVersionRepoDbConfig } from '../../../packages/system-worker/src/ServiceVersionRepo/serviceVersionRepoDbConfig.ts';
import { membershipV1 } from '../src/zerospin/models/membershipV1.ts';
import { teamInvitationV1 } from '../src/zerospin/models/teamInvitationV1.ts';
import { team } from '../src/zerospin/team.ts';
/* oxlint-enable eslint/no-restricted-imports */

import { membership, teamInvitation } from './selection/directoryImports.ts';
import { directoryUsers } from './selection/directoryUsersV1.ts';
import { directory } from './selection/directoryV1.ts';

const publisher = makeAggregate({
  definition: team,
  version: 2,
  actors: { directory },
  models: { membership: membershipV1, teamInvitation: teamInvitationV1 },
});
const branch = upgradeService({ branchFrom: directoryUsers, version: 2 });
const system = makeSystem({
  name: 'chatroom',
  aggregates: { team: { releases: { 2: publisher } } },
  services: { users: { releases: { 1: directoryUsers, 2: branch } } },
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
                upserted: [{ ...invitation, status: 'revoked' }],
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
          expect(result.outcome.result._tag).toBe('Success');
          if (row.serviceIndex === 1) {
            importBranchPage(
              inherited,
              branch.models,
              null,
              readPage(original, directoryUsers, null),
              serviceVersionRepoDbConfig.schema.materializationHead
                .serviceIndex,
            );
            expect(
              inherited.select().from(membership.drizzleSchema).all(),
            ).toMatchObject([
              { aggregateId: 'red', resourceId: 'mem_alice', userId: 'alice' },
            ]);
            expect(
              inherited.select().from(teamInvitation.drizzleSchema).all(),
            ).toMatchObject([
              { aggregateId: 'red', resourceId: 'inv_bob', status: 'pending' },
            ]);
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
            serviceRelease: branch,
          });
          assert.isDefined(replayed);
          if (row.serviceIndex === 2) {
            const prior = { _tag: 'Success', success: 'pending' };
            expect(row.outcome.result).toEqual(prior);
            expect(replayed.outcome.result).toEqual(prior);
          }
          expect(replayed.outcome.result._tag).toBe('Success');
        }
        expect(
          inherited.select().from(teamInvitation.drizzleSchema).all(),
        ).toMatchObject([{ status: 'revoked' }]);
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
          result: {
            _tag: 'Failure',
            failure: {
              code: 'operation-unique-conflict',
              extra: { modelName: 'membership', operationName: 'create' },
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
