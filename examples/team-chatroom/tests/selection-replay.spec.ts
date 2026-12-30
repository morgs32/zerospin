import { assert, describe, expect, it } from '@effect/vitest';
import { makeResourceDbConfig } from '@zerospin/core/drizzle/make/makeDbConfig/makeDbConfig';
import { readEnrolledSelection } from '@zerospin/core/models/reads/readActorSelection';
import type { IAnyModels } from '@zerospin/core/models/types';
import { makeConfig } from '@zerospin/core/system/make/makeConfig';
import { openHarnessDb } from '@zerospin/core/testing/systemHarness/openHarnessDb';
import {
  makeSystem,
  makeSystemSpec,
  upgradeAggregate,
  upgradeService,
} from '@zerospin/sdk/server';
import { makeSelectionFanoutQueue } from '@zerospin/system-worker/makeSelectionFanoutQueue/makeSelectionFanoutQueue';
import { sql } from 'drizzle-orm';
import * as Effect from 'effect/Effect';
import * as Exit from 'effect/Exit';
import { identity } from 'effect/Function';
import * as Layer from 'effect/Layer';
import { afterAll, vi } from 'vitest';

/* oxlint-disable eslint/no-restricted-imports -- Exercise the Team release with the production replay transaction. */
import { aggregateVersionRepoDbConfig } from '../../../packages/system-worker/src/AggregateVersionRepo/aggregateVersionRepoDbConfig.ts';
import { materializeCommandTx } from '../../../packages/system-worker/src/AggregateVersionRepo/materializeCommandTx.ts';
import {
  aggregateSelectionDbConfig,
  enrollAggregateSelectionTx,
  selectionDbConfig,
} from '../../../packages/system-worker/src/makeSelectionFanoutQueue/selectionStorage.ts';
import { ServiceVersionChains } from '../../../packages/system-worker/src/repoServices/ServiceVersionChains.ts';
import { importBranchPage } from '../../../packages/system-worker/src/resourceBranch/importBranchPage.ts';
import { admitAggregateSelection } from '../../../packages/system-worker/src/ServiceChain/admitAggregateSelection.ts';
import { serviceChainDbConfig } from '../../../packages/system-worker/src/ServiceChain/serviceChainDbConfig.ts';
import { membershipV1 } from '../src/zerospin/models/membershipV1.ts';
import { teamInvitationV1 } from '../src/zerospin/models/teamInvitationV1.ts';
import { system } from '../src/zerospin/system.ts';
import { teamV2 } from '../src/zerospin/teamV2.ts';
import { usersV1 } from '../src/zerospin/usersV1.ts';
/* oxlint-enable eslint/no-restricted-imports */

import { directory } from './selection/directoryV1.ts';
import { openSelectionAlarms } from './selection/openSelectionAlarms.ts';

vi.mock('cloudflare:workers', () => ({ env: {} }));

const { managedRuntime } = makeConfig({ system });
afterAll(() => managedRuntime.dispose());
const models: IAnyModels = teamV2.models;
const { selections, pendingChanges } = selectionDbConfig.schema;
const invitations = {
  systemId: system.name,
  aggregateName: 'team',
  aggregateVersion: 2,
  aggregateId: 'red',
  serviceName: 'users',
  serviceVersion: 1,
  actorName: 'invitationPublisher',
  actorVersion: 1,
  namespace: 'teamInvitations',
};
const openEmpty = openHarnessDb(
  makeResourceDbConfig({
    models,
    otherTables: aggregateVersionRepoDbConfig.tables,
  }),
);
const offer = {
  id: 'inv_offer',
  requestedByUserId: 'alice',
  targetUserId: 'bob',
  targetEmail: null,
  role: 'member',
  status: 'pending',
  expiresAt: 100,
  respondedByUserId: null,
  responseActionId: null,
  createdAt: new Date(0),
  updatedAt: new Date(0),
} as const;
const openTeam = Effect.gen(function* () {
  const db = yield* openEmpty;
  db.insert(teamInvitationV1.drizzleSchema)
    .values(yield* teamInvitationV1.table.encodeRow(offer))
    .run();
  return db;
});

describe('Invitation selection during replay', () => {
  it.effect(
    'refuses fresh deliveries to a release that only inherits the import for replay',
    () =>
      Effect.gen(function* () {
        const usersV2 = upgradeService({ branchFrom: usersV1, version: 2 });
        const spec = makeSystemSpec({
          system: makeSystem({
            ...system,
            services: { users: { releases: { 1: usersV1, 2: usersV2 } } },
          }),
        });
        const db = yield* openHarnessDb(serviceChainDbConfig);
        const systemId = 'chatroom';
        const source = {
          systemId,
          aggregateName: 'team',
          aggregateVersion: 2,
          aggregateId: 'red',
        };
        const refusal = yield* Effect.exit(
          admitAggregateSelection({
            db,
            key: { systemId, serviceName: 'users' },
            registered: spec,
            commitWithRecovery: identity,
            delivery: {
              source,
              binding: {
                ...source,
                actorName: 'invitationPublisher',
                actorVersion: 1,
                namespace: 'teamInvitations',
                serviceName: 'users',
                serviceVersion: 2,
              },
              input: {
                _tag: 'Initial',
                sourceIndex: 0,
                changes: { upserted: [], deleted: [] },
              },
            },
          }).pipe(
            Effect.provideService(ServiceVersionChains, {
              getRepo: () => Effect.die('Unexpected history read'),
            }),
          ),
        );
        expect(Exit.findErrorOption(refusal)).toMatchObject({
          value: { code: 'selection-binding-mismatch' },
        });
        expect(
          db.select().from(serviceChainDbConfig.schema.commands).all(),
        ).toEqual([]);
        expect(
          db
            .select()
            .from(serviceChainDbConfig.schema.selectionAssignments)
            .all(),
        ).toEqual([]);
      }),
  );
  it.effect('captures the inherited branch rows in the pending baseline', () =>
    Effect.gen(function* () {
      const db = yield* openEmpty;
      const checkpoint = {
        caughtUpThrough: 7,
        dispositionChainHash: 'a'.repeat(64),
      };
      importBranchPage(
        db,
        models,
        null,
        {
          rows: [
            {
              lastIndex: 3,
              modelName: 'teamInvitation',
              resourceId: offer.id,
              deleted: false,
              resource: JSON.stringify({
                ...offer,
                modelName: 'teamInvitation',
                version: 1,
              }),
            },
          ],
          checkpoint,
        },
        aggregateVersionRepoDbConfig.schema.materializationHead.aggregateIndex,
      );
      yield* enrollAggregateSelectionTx(db, invitations, teamV2);
      const pending = db
        .select()
        .from(aggregateSelectionDbConfig.schema.pendingBaselines)
        .get();
      assert.isDefined(pending);
      const selection = db.select().from(selections).get();
      assert.isDefined(selection);
      const { resources } =
        yield* aggregateSelectionDbConfig.tables.pendingBaselines.decodeRow(
          pending,
        );
      expect(resources).toEqual(
        yield* readEnrolledSelection({ db, release: teamV2, selection }),
      );
      expect(resources).toMatchObject([{ id: offer.id, status: 'pending' }]);
      expect(db.select().from(pendingChanges).all()).toEqual([]);
    }),
  );
  it.effect(
    'retains replay deltas from the first failed application and never resends a restored evaluation',
    () =>
      Effect.gen(function* () {
        const release = upgradeAggregate({
          rebuildFrom: teamV2,
          version: 3,
          actors: { directory },
        });
        const db = yield* openTeam;
        const binding = {
          ...invitations,
          aggregateVersion: 3,
          actorName: 'directory',
          namespace: 'directory',
        };
        yield* enrollAggregateSelectionTx(db, binding, release);
        const search = { ...binding, serviceName: 'search' };
        yield* enrollAggregateSelectionTx(db, search, release);
        const team = {
          aggregateName: 'team',
          aggregateVersion: 2,
          aggregateId: 'red',
        };
        const replay = {
          key: { ...team, aggregateVersion: 3, systemId: system.name },
          aggregateRelease: release,
          commitWithRecovery: identity,
          mode: 'replay',
          retainedCommand: null,
        } as const;
        const actor = {
          ...team,
          kind: 'actor',
          origin: 'system',
          actorName: 'system',
          actorVersion: 2,
          contractVersion: 1,
        } as const;
        const accept = {
          ...replay,
          row: {
            ...actor,
            id: 'cmd_accept',
            aggregateIndex: 1,
            commandName: 'applyInvitationAction',
            payload: JSON.stringify({
              invitationId: 'inv_offer',
              actionId: 'iva_accept',
              userId: 'bob',
              action: 'accept',
              verifiedEmail: null,
              observedAt: 1,
            }),
            outcome: {
              _tag: 'Success',
              success: 'accepted',
              finalizedAt: new Date(1),
            },
          },
        } as const;
        db.run(sql`CREATE TRIGGER abort_replay BEFORE INSERT ON aggregateVersionChainOutbox
          BEGIN SELECT RAISE(ABORT, 'abort replay'); END`);
        const aborted = yield* Effect.exit(materializeCommandTx(db, accept));
        expect(aborted).toMatchObject({
          _tag: 'Failure',
          cause: {
            reasons: [
              {
                defect: {
                  cause: { message: expect.stringContaining('abort replay') },
                },
              },
            ],
          },
        });
        expect(
          db.select().from(teamInvitationV1.drizzleSchema).get(),
        ).toMatchObject({ status: 'pending' });
        expect(db.select().from(membershipV1.drizzleSchema).all()).toEqual([]);
        expect(
          db
            .select()
            .from(aggregateVersionRepoDbConfig.schema.materializationHead)
            .all(),
        ).toEqual([]);
        expect(db.select().from(selections).all()).toMatchObject([{ tip: 0 }]);
        expect(db.select().from(pendingChanges).all()).toEqual([]);
        db.run(sql`DROP TRIGGER abort_replay`);

        const first = yield* materializeCommandTx(db, accept);
        assert.isDefined(first);
        expect(first.outcome).toEqual(accept.row.outcome);
        const original = db.select().from(pendingChanges).all();
        expect(original).toHaveLength(1);
        expect(
          yield* selectionDbConfig.tables.pendingChanges.decodeRow(
            original[0]!,
          ),
        ).toMatchObject({
          sourceIndex: 1,
          previousSourceIndex: 0,
          changes: {
            upserted: [{ modelName: 'membership', id: 'mem_bob' }],
            deleted: [{ modelName: 'teamInvitation', id: 'inv_offer' }],
          },
        });
        const last = yield* materializeCommandTx(db, {
          ...replay,
          row: {
            ...actor,
            id: 'cmd_remove',
            aggregateIndex: 2,
            commandName: 'removeTeamMember',
            contractVersion: 2,
            payload: JSON.stringify({ userId: 'bob' }),
            outcome: {
              _tag: 'Success',
              success: null,
              finalizedAt: new Date(2),
            },
          },
        });
        assert.isDefined(last);
        const pending = db
          .select()
          .from(pendingChanges)
          .orderBy(pendingChanges.sourceIndex)
          .all();
        expect(pending).toHaveLength(2);
        expect(pending[0]).toEqual(original[0]);
        // Removing only the membership brings the unchanged invitation back.
        expect(
          yield* selectionDbConfig.tables.pendingChanges.decodeRow(pending[1]!),
        ).toMatchObject({
          sourceIndex: 2,
          previousSourceIndex: 1,
          changes: {
            upserted: [
              {
                modelName: 'teamInvitation',
                id: 'inv_offer',
                status: 'accepted',
              },
            ],
            deleted: [{ modelName: 'membership', id: 'mem_bob' }],
          },
        });

        // Users reaches 2, but Search still needs the failed delta and its successor.
        const offered: number[][] = [];
        const queue = makeSelectionFanoutQueue({
          db,
          recoveryRegistry: (yield* openSelectionAlarms).recoveryRegistry,
          admitAggregateSelection: ({ binding, inputs }) => {
            if (binding.serviceName === 'search') {
              offered.push(inputs.map(input => input.sourceIndex));
              if (inputs[0]!.sourceIndex === 1) {
                return Effect.fail({ code: 'selection-outcome-failed' });
              }
            }
            return Effect.succeed(
              inputs.map(({ sourceIndex }) => ({
                binding,
                sourceIndex,
                destinationIndex: sourceIndex + 1,
                id: `cmd_${sourceIndex}`,
                applied: true,
              })),
            );
          },
        });
        const failed = yield* Effect.exit(queue.catchup(search));
        expect(Exit.findErrorOption(failed)).toMatchObject({
          value: { code: 'selection-outcome-failed' },
        });
        expect(yield* queue.catchup(binding)).toBe(2);
        const [subscriber] = queue.due();
        assert.isDefined(subscriber);
        const retry = yield* Effect.exit(queue.deliver(subscriber));
        expect(Exit.findErrorOption(retry)).toMatchObject({
          value: { code: 'selection-outcome-failed' },
        });
        expect(offered).toEqual([[0], [1, 2], [1, 2]]);
        expect(
          db
            .select()
            .from(pendingChanges)
            .orderBy(pendingChanges.sourceIndex)
            .all(),
        ).toEqual(pending);

        const restored = yield* openTeam;
        yield* enrollAggregateSelectionTx(restored, binding, release);
        const tips = restored.select().from(selections).all();
        for (const retainedCommand of [first, last]) {
          yield* materializeCommandTx(restored, {
            ...replay,
            row: retainedCommand,
            retainedCommand,
          });
        }
        expect(
          restored.select().from(teamInvitationV1.drizzleSchema).get(),
        ).toMatchObject({ status: 'accepted' });
        expect(restored.select().from(selections).all()).toEqual(tips);
        expect(restored.select().from(pendingChanges).all()).toEqual([]);
      }).pipe(
        Effect.provide(Layer.effectContext(managedRuntime.contextEffect)),
      ),
  );
});
