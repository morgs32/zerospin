import type { IDb } from '@zerospin/core/drizzle/types';
import type { IAnyModels } from '@zerospin/core/models/types';
import { readRpcEnvelope } from '@zerospin/core/utils/readRpcEnvelope';
import {
  ensureZerospinError,
  makeZerospinError,
  type IAnyError,
  type IZerospinErrorJson,
} from '@zerospin/error';
import type { IRpcEnvelope } from '@zerospin/logger';
import type { AnySQLiteColumn } from 'drizzle-orm/sqlite-core';
import * as Effect from 'effect/Effect';

import type { IRecoveryRegistry } from '../makeRecoveryRegistry/makeRecoveryRegistry.js';
import {
  installStagedResources,
  stageResourceChanges,
} from '../resourceBranch/importBranchPage.js';
import type {
  IResourceBranchCheckpoint,
  IResourceBranchCursor,
  IResourceBranchPage,
} from '../resourceBranch/resourceBranch.js';

import { actorEnrollmentDbConfig } from './actorEnrollmentDbConfig.js';

export type IActorInitializationStatus =
  | { status: 'initializing' }
  | { status: 'ready' }
  | { status: 'failed'; code: string };

type IEnrollmentError = IAnyError | IZerospinErrorJson;

type IEnrollmentRpc<A> = Promise<IRpcEnvelope<A, IZerospinErrorJson>>;
interface IEnrollingActor {
  actorName: string;
  actorVersion: number;
  actorPath: string;
}

const { actorEnrollment, resourceChangeIndex } = actorEnrollmentDbConfig.schema;

function initializationStatus(db: IDb): IActorInitializationStatus {
  const row = db.select().from(actorEnrollment).get();
  if (row?.failureCode != null) {
    return { status: 'failed', code: row.failureCode };
  }
  return { status: row?.ready ? 'ready' : 'initializing' };
}

/** Drizzle wraps a failed statement in a query error. Classify the underlying SQLite failure. */
function classifyActorInstallError(error: unknown): IAnyError {
  if (error instanceof SyntaxError) {
    return ensureZerospinError({ code: 'branch-resource-invalid', error });
  }
  let detail = error;
  const visited = new Set<unknown>();
  while (
    detail instanceof Error &&
    detail.cause != null &&
    !visited.has(detail)
  ) {
    visited.add(detail);
    detail = detail.cause;
  }
  const code =
    detail instanceof Error && 'code' in detail ? detail.code : undefined;
  const message =
    detail instanceof Error
      ? detail.message
      : typeof detail === 'string'
        ? detail
        : '';
  // SQLite's extended result codes retain SQLITE_CONSTRAINT (19) in the low byte.
  const constraint =
    (typeof code === 'number' && (code & 0xff) === 19) ||
    (typeof code === 'string' && /^SQLITE_CONSTRAINT(?:_|$)/.test(code)) ||
    /\bSQLITE_CONSTRAINT(?:_[A-Z]+)?\b|\b(?:unique|foreign key|not null|check|primary key) constraint failed\b/i.test(
      message,
    );
  return ensureZerospinError({
    code: constraint
      ? 'actor-resource-install-conflict'
      : 'actor-resource-install-failed',
    error,
  });
}

/** Recovery owns one page per alarm. Only the local transaction publishes that page's cursor. */
export function makeActorEnrollment<R>(props: {
  db: IDb;
  indexColumn: AnySQLiteColumn<{ data: number }>;
  recoveryRegistry: IRecoveryRegistry<R>;
  storage: Pick<DurableObjectStorage, 'sync'>;
  models: Effect.Effect<IAnyModels, IEnrollmentError, R>;
  actor: IEnrollingActor;
  ownerRepo: Effect.Effect<
    {
      readPage(
        cursor: IResourceBranchCursor | null,
      ): IEnrollmentRpc<IResourceBranchPage>;
    },
    IEnrollmentError,
    R
  >;
  actorChain: Effect.Effect<
    {
      initializeCheckpoint(
        checkpoint: IResourceBranchCheckpoint,
      ): IEnrollmentRpc<void>;
      notifyReady(): IEnrollmentRpc<void>;
      notifyInitializationFailed(props: { code: string }): IEnrollmentRpc<void>;
    },
    IEnrollmentError,
    R
  >;
  versionChain: Effect.Effect<
    {
      enrollActorFromImportedCheckpoint(
        props: IEnrollingActor & { checkpoint: IResourceBranchCheckpoint },
      ): IEnrollmentRpc<void>;
    },
    IEnrollmentError,
    R
  >;
}) {
  const { db, recoveryRegistry } = props;
  const name = 'initializeActorProjection';
  const progress = () => db.select().from(actorEnrollment).get();

  const importPage = Effect.fn('ActorEnrollment.importPage')(function* (
    cursor: IResourceBranchCursor | null,
  ) {
    const models = yield* props.models;
    const owner = yield* props.ownerRepo;
    const page = yield* Effect.promise(() => owner.readPage(cursor)).pipe(
      Effect.flatMap(readRpcEnvelope),
    );
    const checkpoint = yield* Effect.try({
      try: () =>
        db.transaction(tx => {
          const row = tx.select().from(actorEnrollment).get();
          if (
            !row ||
            row.caughtUpThrough !== null ||
            row.failureCode !== null ||
            row.lastIndex !== (cursor?.lastIndex ?? null) ||
            row.modelName !== (cursor?.modelName ?? null) ||
            row.resourceId !== (cursor?.resourceId ?? null)
          ) {
            return null;
          }
          stageResourceChanges(tx, models, page.rows);
          if (page.checkpoint !== null) {
            installStagedResources(
              tx,
              models,
              page.checkpoint,
              props.indexColumn,
            );
            tx.delete(resourceChangeIndex).run();
          }
          const last = page.rows.at(-1) ?? cursor;
          tx.update(actorEnrollment)
            .set({
              lastIndex: last?.lastIndex ?? null,
              modelName: last?.modelName ?? null,
              resourceId: last?.resourceId ?? null,
              caughtUpThrough: page.checkpoint?.caughtUpThrough ?? null,
              dispositionChainHash:
                page.checkpoint?.dispositionChainHash ?? null,
            })
            .run();
          return page.checkpoint;
        }),
      catch: classifyActorInstallError,
    });
    yield* Effect.promise(() => props.storage.sync());
    return checkpoint;
  });

  const initialize = Effect.fn('ActorEnrollment.initialize')(function* () {
    const row = progress();
    if (row === undefined || row.ready || row.failureCode !== null) return;
    const cursor =
      row.lastIndex !== null &&
      row.modelName !== null &&
      row.resourceId !== null
        ? {
            lastIndex: row.lastIndex,
            modelName: row.modelName,
            resourceId: row.resourceId,
          }
        : null;
    const checkpoint =
      row.caughtUpThrough !== null && row.dispositionChainHash !== null
        ? {
            caughtUpThrough: row.caughtUpThrough,
            dispositionChainHash: row.dispositionChainHash,
          }
        : yield* importPage(cursor);
    if (checkpoint === null) return;
    const history = yield* props.actorChain;
    yield* Effect.promise(() => history.initializeCheckpoint(checkpoint)).pipe(
      Effect.flatMap(readRpcEnvelope),
    );
    const source = yield* props.versionChain;
    const { actorName, actorVersion, actorPath } = props.actor;
    yield* Effect.promise(() =>
      source.enrollActorFromImportedCheckpoint({
        actorName,
        actorVersion,
        actorPath,
        checkpoint,
      }),
    ).pipe(Effect.flatMap(readRpcEnvelope));
    db.update(actorEnrollment).set({ ready: true }).run();
    yield* Effect.promise(() => props.storage.sync());
  });

  recoveryRegistry.register(
    name,
    Effect.gen(function* () {
      if (progress()?.notified) return;
      // Re-arm even if the host interrupts this invocation before its final acknowledgement.
      yield* recoveryRegistry.hold(name);
      yield* initialize().pipe(
        Effect.catch(error => {
          if (!isPermanentImportFailure(error.code)) return Effect.fail(error);
          return Effect.sync(() =>
            db.update(actorEnrollment).set({ failureCode: error.code }).run(),
          );
        }),
      );
      const status = initializationStatus(db);
      if (status.status === 'initializing') return;
      const history = yield* props.actorChain;
      yield* Effect.promise(() =>
        status.status === 'failed'
          ? history.notifyInitializationFailed({ code: status.code })
          : history.notifyReady(),
      ).pipe(Effect.flatMap(readRpcEnvelope));
      db.update(actorEnrollment).set({ notified: true }).run();
      yield* recoveryRegistry.release(name);
    }),
  );

  return {
    status: () => initializationStatus(db),
    requireReady: Effect.fn('ActorEnrollment.requireReady')(function* () {
      const status = initializationStatus(db);
      if (status.status !== 'ready') {
        return yield* makeZerospinError(
          status.status === 'failed' ? status.code : 'actor-initializing',
        );
      }
    }),
    start: Effect.fn('ActorEnrollment.start')(function* () {
      if (progress()?.notified) return;
      yield* recoveryRegistry.hold(name);
      db.insert(actorEnrollment)
        .values({ singletonId: 1 })
        .onConflictDoNothing()
        .run();
    }),
  };
}

function isPermanentImportFailure(code: string) {
  return [
    'actor-initial-checkpoint-conflict',
    'service-branch-cursor-invalid',
    'aggregate-branch-cursor-invalid',
    'fanout-subscriber-index-invalid',
    'branch-model-missing',
    'branch-resource-missing',
    'branch-resource-invalid',
    'actor-resource-install-conflict',
    'node-resource-model-invalid',
    'node-resource-invalid',
  ].includes(code);
}
