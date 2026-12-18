import type { IDb } from '@zerospin/core/drizzle/types';
import type { IAnyModels } from '@zerospin/core/models/types';
import { readRpcEnvelope } from '@zerospin/core/utils/readRpcEnvelope';
import { makeZerospinError, type IZerospinErrorJson } from '@zerospin/error';
import type { IRpcEnvelope } from '@zerospin/logger';
import type { AnySQLiteColumn } from 'drizzle-orm/sqlite-core';
import * as Effect from 'effect/Effect';
import * as Semaphore from 'effect/Semaphore';

import type { IRecoveryRegistry } from '../makeRecoveryRegistry/makeRecoveryRegistry.js';
import {
  importBranchPage,
  readBranchImport,
} from '../resourceBranch/importBranchPage.js';
import {
  resourceBranchDbConfig,
  type IResourceBranchCursor,
  type IResourceBranchPage,
} from '../resourceBranch/resourceBranch.js';

/** Retain each page locally and keep the alarm armed until both Chains acknowledge enrollment. */
export function makeAgentEnrollment<R>(props: {
  db: IDb;
  models: Effect.Effect<IAnyModels, unknown, R>;
  indexColumn: AnySQLiteColumn<{ data: number }>;
  recoveryRegistry: IRecoveryRegistry<R>;
  advance: () => Promise<IRpcEnvelope<boolean, IZerospinErrorJson>>;
}) {
  const { db, recoveryRegistry } = props;
  const name = 'initializeAgentProjection';
  const ready = () => readBranchImport(db).acknowledged;
  const enrollment = Semaphore.makeUnsafe(1);
  const advance = Effect.gen(function* () {
    if (ready()) return;
    const enrolled = yield* Effect.promise(props.advance).pipe(
      Effect.flatMap(readRpcEnvelope),
    );
    if (!enrolled) return;
    db.transaction(tx => {
      tx.update(resourceBranchDbConfig.schema.branchImport)
        .set({ acknowledged: true })
        .run();
      tx.delete(resourceBranchDbConfig.schema.resourceChangeIndex).run();
    });
  }).pipe(enrollment.withPermits(1));
  recoveryRegistry.register(name, advance, () => !ready());
  return {
    finish: Effect.gen(function* () {
      while (!ready()) yield* advance;
    }),
    start: Effect.fn('AgentEnrollment.start')(function* () {
      const { branchImport } = resourceBranchDbConfig.schema;
      if (db.select().from(branchImport).get()) return;
      yield* Effect.sync(() => {
        db.insert(branchImport)
          .values({ singletonId: 1 })
          .onConflictDoNothing()
          .run();
      }).pipe(recoveryRegistry.commitWithRecovery);
    }),
    importOwnerPage: Effect.fn('AgentVersionRepo.importOwnerPage')(function* (
      cursor: IResourceBranchCursor | null,
      page: IResourceBranchPage,
    ) {
      const models = yield* props.models;
      importBranchPage(db, models, cursor, page, props.indexColumn);
      return readBranchImport(db).checkpoint;
    }),
    requireReady: () =>
      ready()
        ? Effect.void
        : Effect.fail(makeZerospinError('agent-projection-initializing')),
  };
}
