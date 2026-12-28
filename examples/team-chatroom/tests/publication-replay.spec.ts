import { assert, describe, expect, it } from '@effect/vitest';
import { makeCommandPayloadCodec } from '@zerospin/core/contracts/makeCommandPayloadCodec';
import { makeResourceDbConfig } from '@zerospin/core/drizzle/make/makeDbConfig/makeDbConfig';
import { selectionPayload } from '@zerospin/core/models/importAggregateSelection';
import type { IAnyModels } from '@zerospin/core/models/types';
import { makeConfig } from '@zerospin/core/system/make/makeConfig';
import { openHarnessDb } from '@zerospin/core/testing/systemHarness/openHarnessDb';
import {
  makeSystem,
  makeSystemSpec,
  upgradeService,
} from '@zerospin/sdk/server';
import * as Effect from 'effect/Effect';
import { identity } from 'effect/Function';
import * as Layer from 'effect/Layer';
import * as Schema from 'effect/Schema';
import { afterAll } from 'vitest';

/* oxlint-disable eslint/no-restricted-imports -- Exercise the Team release with the production replay transaction. */
import { aggregateVersionRepoDbConfig } from '../../../packages/system-worker/src/AggregateVersionRepo/aggregateVersionRepoDbConfig.ts';
import { materializeCommandTx } from '../../../packages/system-worker/src/AggregateVersionRepo/materializeCommandTx.ts';
import {
  completeAggregateBranch,
  publicationDbConfig,
} from '../../../packages/system-worker/src/AggregateVersionRepo/selectionPublications.ts';
import { ServiceVersionChains } from '../../../packages/system-worker/src/repoServices/ServiceVersionChains.ts';
import {
  importBranchPage,
  readBranchImport,
} from '../../../packages/system-worker/src/resourceBranch/importBranchPage.ts';
import { admitAggregateSelection } from '../../../packages/system-worker/src/ServiceChain/admitAggregateSelection.ts';
import { serviceChainDbConfig } from '../../../packages/system-worker/src/ServiceChain/serviceChainDbConfig.ts';
import { teamInvitationV1 } from '../src/zerospin/models/teamInvitationV1.ts';
import { system } from '../src/zerospin/system.ts';
import { teamV2 } from '../src/zerospin/teamV2.ts';
import { usersV1 } from '../src/zerospin/usersV1.ts';
/* oxlint-enable eslint/no-restricted-imports */

const { managedRuntime } = makeConfig({ system });
afterAll(() => managedRuntime.dispose());
const models: IAnyModels = teamV2.models;
const { selectionPublications } = publicationDbConfig.schema;
const openEmpty = openHarnessDb(
  makeResourceDbConfig({
    models,
    otherTables: {
      ...aggregateVersionRepoDbConfig.tables,
      ...publicationDbConfig.tables,
    },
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
        const error = yield* Effect.flip(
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
        expect(error.code).toBe('selection-binding-mismatch');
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
    'publishes the inherited branch checkpoint when the import is acknowledged',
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
        expect(readBranchImport(db).acknowledged).toBe(false);
        expect(db.select().from(selectionPublications).all()).toEqual([]);
        yield* completeAggregateBranch(
          db,
          teamV2,
          { systemId: 'sys_test', aggregateId: 'red' },
          checkpoint.caughtUpThrough,
        ).pipe(
          Effect.provide(Layer.effectContext(managedRuntime.contextEffect)),
        );
        expect(readBranchImport(db).acknowledged).toBe(true);
        const pending = db.select().from(selectionPublications).all();
        expect(pending).toMatchObject([
          { sourceIndex: 7, modelName: 'teamInvitation' },
        ]);
        expect(
          yield* Schema.decodeUnknownEffect(
            makeCommandPayloadCodec(selectionPayload),
          )(pending[0]!.payload),
        ).toMatchObject({
          aggregateId: 'red',
          upserted: [{ id: offer.id, status: 'pending' }],
        });
      }),
  );
  it.effect(
    'publishes only the completed rebuild snapshot and restores retained commands without republishing',
    () =>
      Effect.gen(function* () {
        const db = yield* openTeam;
        const team = {
          aggregateName: 'team',
          aggregateVersion: 2,
          aggregateId: 'red',
        };
        const replay = {
          key: { ...team, systemId: system.name },
          aggregateRelease: teamV2,
          commitWithRecovery: identity,
          mode: 'replay',
          rebuildThrough: 2,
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
        const decline = yield* materializeCommandTx(db, {
          ...replay,
          row: {
            ...actor,
            id: 'cmd_decline',
            aggregateIndex: 1,
            commandName: 'applyInvitationAction',
            payload: JSON.stringify({
              invitationId: 'inv_offer',
              actionId: 'iva_decline',
              userId: 'bob',
              action: 'decline',
              verifiedEmail: null,
              observedAt: 1,
            }),
            outcome: {
              result: { _tag: 'Success', success: 'declined' },
              finalizedAt: new Date(1),
            },
          },
        });
        assert.isDefined(decline);
        expect(
          db.select().from(teamInvitationV1.drizzleSchema).get(),
        ).toMatchObject({ status: 'declined' });
        expect(db.select().from(selectionPublications).all()).toEqual([]);

        // The checkpoint includes invitations changed by earlier commands.
        const last = yield* materializeCommandTx(db, {
          ...replay,
          row: {
            ...actor,
            id: 'cmd_member',
            aggregateIndex: 2,
            commandName: 'addTeamMember',
            payload: JSON.stringify({ userId: 'alice' }),
            outcome: {
              result: { _tag: 'Success', success: null },
              finalizedAt: new Date(2),
            },
          },
        });
        assert.isDefined(last);
        const pending = db.select().from(selectionPublications).all();
        expect(pending).toMatchObject([
          { sourceIndex: 2, modelName: 'teamInvitation' },
        ]);
        const [publication] = pending;
        assert.isDefined(publication);
        const payload = yield* Schema.decodeUnknownEffect(
          makeCommandPayloadCodec(selectionPayload),
        )(publication.payload);
        expect(payload).toMatchObject({
          aggregateId: 'red',
          upserted: [{ id: 'inv_offer', status: 'declined' }],
          deleted: [],
        });

        const restored = yield* openTeam;
        for (const retainedCommand of [decline, last]) {
          yield* materializeCommandTx(restored, {
            ...replay,
            row: retainedCommand,
            retainedCommand,
          });
        }
        expect(
          restored.select().from(teamInvitationV1.drizzleSchema).get(),
        ).toMatchObject({ status: 'declined' });
        expect(restored.select().from(selectionPublications).all()).toEqual([]);
      }).pipe(
        Effect.provide(Layer.effectContext(managedRuntime.contextEffect)),
      ),
  );
});
