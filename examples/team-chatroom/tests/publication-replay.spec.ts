import { assert, describe, expect, it } from '@effect/vitest';
import { makeResourceDbConfig } from '@zerospin/core/drizzle/make/makeDbConfig/makeDbConfig';
import { readEnrolledSelection } from '@zerospin/core/models/reads/readActorSelection';
import type { IAnyModels } from '@zerospin/core/models/types';
import { makeConfig } from '@zerospin/core/system/make/makeConfig';
import { openHarnessDb } from '@zerospin/core/testing/systemHarness/openHarnessDb';
import { makeQueryDbVersion } from '@zerospin/sdk';
import {
  defineAggregateActor,
  makeActor,
  makeSystem,
  makeSystemSpec,
  upgradeAggregate,
  upgradeService,
} from '@zerospin/sdk/server';
import { sql } from 'drizzle-orm';
import * as Effect from 'effect/Effect';
import * as Exit from 'effect/Exit';
import { identity } from 'effect/Function';
import * as Layer from 'effect/Layer';
import { afterAll } from 'vitest';

/* oxlint-disable eslint/no-restricted-imports -- Exercise the Team release with the production replay transaction. */
import { aggregateVersionRepoDbConfig } from '../../../packages/system-worker/src/AggregateVersionRepo/aggregateVersionRepoDbConfig.ts';
import { materializeCommandTx } from '../../../packages/system-worker/src/AggregateVersionRepo/materializeCommandTx.ts';
import {
  enrollSelectionTx,
  selectionDbConfig,
} from '../../../packages/system-worker/src/makeSelectionFanoutQueue/selectionStorage.ts';
import { ServiceVersionChains } from '../../../packages/system-worker/src/repoServices/ServiceVersionChains.ts';
import { importBranchPage } from '../../../packages/system-worker/src/resourceBranch/importBranchPage.ts';
import { admitAggregateSelection } from '../../../packages/system-worker/src/ServiceChain/admitAggregateSelection.ts';
import { serviceChainDbConfig } from '../../../packages/system-worker/src/ServiceChain/serviceChainDbConfig.ts';
import { membershipV1 } from '../src/zerospin/models/membershipV1.ts';
import { publishedInvitationV1 } from '../src/zerospin/models/publishedInvitationV1.ts';
import { teamInvitationV1 } from '../src/zerospin/models/teamInvitationV1.ts';
import { system } from '../src/zerospin/system.ts';
import { teamV2 } from '../src/zerospin/teamV2.ts';
import { usersV1 } from '../src/zerospin/usersV1.ts';
/* oxlint-enable eslint/no-restricted-imports */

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
  actorName: 'invitationDirectory',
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

describe('Invitation publication during replay', () => {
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
                actorName: 'invitationDirectory',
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
  it.effect(
    'reads the inherited branch rows at enrollment without storing an initial snapshot',
    () =>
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
          aggregateVersionRepoDbConfig.schema.materializationHead
            .aggregateIndex,
        );
        yield* enrollSelectionTx(db, invitations);
        const selection = db.select().from(selections).get();
        assert.isDefined(selection);
        expect(
          yield* readEnrolledSelection({ db, release: teamV2, selection }),
        ).toMatchObject([{ id: offer.id, status: 'pending' }]);
        expect(db.select().from(pendingChanges).all()).toEqual([]);
      }),
  );
  it.effect(
    'retains a shared multi-model delta on first replay and never republishes a restored evaluation',
    () =>
      Effect.gen(function* () {
        const directoryDb = makeQueryDbVersion({
          models: {
            teamInvitation: teamInvitationV1,
            membership: membershipV1,
          },
        });
        const member = directoryDb.config.relations.membership.table;
        const directory = makeActor({
          definition: defineAggregateActor({ name: 'directory' }),
          version: 1,
          db: directoryDb,
          publication: {
            exposedModels: {
              teamInvitation: publishedInvitationV1,
              membership: membershipV1,
            },
          },
          selections: {
            teamInvitation: directoryDb.findMany(teamInvitationV1, {
              where: {
                RAW: row =>
                  sql`${row.targetUserId} not in (select ${member.userId} from ${member})`,
              },
            }),
            membership: directoryDb.findMany(membershipV1),
          },
        });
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
        yield* enrollSelectionTx(db, binding);
        yield* enrollSelectionTx(db, { ...binding, serviceName: 'search' });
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
              result: { _tag: 'Success', success: 'accepted' },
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
        expect(first.outcome.result._tag).toBe('Success');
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
              result: { _tag: 'Success', success: null },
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

        const restored = yield* openTeam;
        yield* enrollSelectionTx(restored, binding);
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
        expect(restored.select().from(pendingChanges).all()).toEqual([]);
      }).pipe(
        Effect.provide(Layer.effectContext(managedRuntime.contextEffect)),
      ),
  );
});
