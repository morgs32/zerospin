import { it } from '@effect/vitest';
import {
  makeAgentImport,
  readImportCursor,
} from '@zerospin/agent-worker/runtime/makeAgentImport';
import { makeResourceDbConfig } from '@zerospin/core/drizzle/make/makeDbConfig/makeDbConfig';
import { makeTx } from '@zerospin/core/drizzle/make/makeTx';
import { openHarnessDb } from '@zerospin/core/testing/systemHarness/openHarnessDb';
import { readPage } from '@zerospin/owner-release-worker/ServiceVersionRepo/readPage';
import { serviceVersionRepoDbConfig } from '@zerospin/owner-release-worker/ServiceVersionRepo/serviceVersionRepoDbConfig';
import { Effect, Exit } from 'effect';
import { describe, expect } from 'vitest';

import { agentRepoDbConfig } from '../../src/agentRepo/agentRepoDbConfig.ts';
import {
  recordResourceChanges,
  type IResourceBranchPage,
} from '../../src/resourceBranch/resourceBranch.ts';
import { serviceExpiryV1 } from '../declarations/agents/serviceExpiryV1.ts';
import { agentReservationV1 } from '../declarations/models/agentReservationV1.ts';
import { agentReservationsV1 } from '../declarations/services/agentReservationsV1.ts';

// SQLite orders these IDs by UTF-8 bytes. JavaScript compares their UTF-16 units in reverse.
const first = 'arv_\uE000';
const second = 'arv_😀';
const ownerConfig = makeResourceDbConfig({
  models: agentReservationsV1.models,
  otherTables: serviceVersionRepoDbConfig.tables,
});

function openImport(earlier: readonly `arv_${string}`[] = []) {
  return Effect.gen(function* () {
    const owner = yield* openHarnessDb(ownerConfig);
    const agent = yield* openHarnessDb(agentRepoDbConfig);
    yield* makeTx('fixture.seedReservations')(function* (tx) {
      for (const id of [second, first, ...earlier] as const) {
        const row = yield* agentReservationV1.table.encodeRow({
          id,
          expiresAt: 120,
          createdAt: new Date(0),
          updatedAt: new Date(0),
        });
        tx.insert(agentReservationV1.drizzleSchema).values(row).run();
        recordResourceChanges(tx, 0, [
          {
            operationName: 'create',
            modelName: 'agentReservation',
            resourceId: id,
          },
        ]);
      }
    })(owner);
    const ids = () =>
      agent.transaction(tx =>
        Array.from(
          makeAgentImport(serviceExpiryV1).resources(tx),
          row => row.id,
        ),
      );
    return { owner, agent, ids };
  });
}

// Recreate the importer on each call so only committed SQLite state survives.
const stagePage = makeTx('fixture.stageAgentPage')(function* (
  tx,
  page: IResourceBranchPage,
) {
  return yield* makeAgentImport(serviceExpiryV1).stagePage({
    tx,
    cursor: readImportCursor(tx),
    input: page,
  });
});

describe('Agent import cursor order', () => {
  it.effect(
    'imports a SQLite page with resource IDs at the same index and model',
    () =>
      Effect.gen(function* () {
        const { owner, agent, ids } = yield* openImport();
        const page = readPage(owner, agentReservationsV1, null);
        expect(page.rows.map(row => row.resourceId)).toEqual([first, second]);
        yield* stagePage(agent, page);
        expect(ids()).toEqual([first, second]);
      }),
  );

  /*
   * 1. End the first page on the smaller UTF-8 ID.
   * 2. Resume with the stored cursor and import the next ID.
   */
  it.effect(
    'resumes in SQLite order across an Agent import page boundary',
    () =>
      Effect.gen(function* () {
        // 1 — Place the pair on opposite sides of the 64-row limit.
        const earlier = Array.from(
          { length: 63 },
          (_, i) => `arv_${i}` as const,
        );
        const { owner, agent, ids } = yield* openImport(earlier);
        const prefix = readPage(owner, agentReservationsV1, null);
        expect(yield* stagePage(agent, prefix)).toBeNull();

        // 2 — Both the owner and the fresh importer must honor the saved cursor.
        const cursor = readImportCursor(agent);
        expect(cursor).toEqual({
          lastIndex: 0,
          modelName: 'agentReservation',
          resourceId: first,
        });
        const page = readPage(owner, agentReservationsV1, cursor);
        expect(page.rows.map(row => row.resourceId)).toEqual([second]);
        expect(yield* stagePage(agent, page)).toMatchObject({
          caughtUpThrough: 0,
        });
        const staged = ids();
        expect(staged).toHaveLength(65);
        expect(staged.slice(-2)).toEqual([first, second]);
      }),
  );

  it.effect(
    'rejects reversed SQLite order without committing part of the page',
    () =>
      Effect.gen(function* () {
        const { owner, agent, ids } = yield* openImport();
        const page = readPage(owner, agentReservationsV1, null);
        const reversed = { ...page, rows: page.rows.toReversed() };
        const result = yield* Effect.exit(stagePage(agent, reversed));
        expect(Exit.findErrorOption(result)).toMatchObject({
          value: { code: 'branch-resource-invalid' },
        });
        expect(readImportCursor(agent)).toBeNull();
        expect(ids()).toEqual([]);
      }),
  );

  it.effect(
    'compares model names in SQLite order before comparing resource IDs',
    () =>
      Effect.gen(function* () {
        const agent = yield* openHarnessDb(agentRepoDbConfig);
        const deletion = {
          lastIndex: 1,
          deleted: true,
          resource: null,
        } as const;
        const rows = [
          { ...deletion, modelName: 'item\uE000', resourceId: 'z_1' },
          { ...deletion, modelName: 'item😀', resourceId: 'a_1' },
        ];
        yield* stagePage(agent, { rows, checkpoint: null });
        expect(readImportCursor(agent)).toEqual({
          lastIndex: 1,
          modelName: 'item😀',
          resourceId: 'a_1',
        });
      }),
  );
});
