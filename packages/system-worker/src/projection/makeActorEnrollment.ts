import { makeTx } from '@zerospin/core/drizzle/make/makeTx';
import type { IDb, ITx } from '@zerospin/core/drizzle/types';
import type { IAnyModels } from '@zerospin/core/models/types';
import { readRpcEnvelope } from '@zerospin/core/utils/readRpcEnvelope';
import {
  ensureZerospinError,
  makeZerospinError,
  type IAnyError,
  type IZerospinErrorJson,
} from '@zerospin/error';
import type { IRpcEnvelope } from '@zerospin/logger';
import { getColumnTable, sql } from 'drizzle-orm';
import type { AnySQLiteColumn } from 'drizzle-orm/sqlite-core';
import * as Effect from 'effect/Effect';

import type { IRecoveryRegistry } from '../makeRecoveryRegistry/makeRecoveryRegistry.js';
import {
  installStagedResources,
  stageResourceChanges,
} from '../resourceBranch/importBranchPage.js';
import type { ImportedActorEnrollment } from '../resourceBranch/ImportedActorEnrollment.js';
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
type IEnrollingActor = Omit<typeof ImportedActorEnrollment.Type, 'checkpoint'>;

const { actorEnrollment, resourceChangeIndex } = actorEnrollmentDbConfig.schema;

const commitActorEnrollmentReady = makeTx('ActorEnrollment.commitReady')(
  function* (
    tx: ITx,
    indexColumn: AnySQLiteColumn<{ data: number }>,
    genesis: string | undefined,
  ) {
    if (genesis !== undefined) {
      tx.run(sql`INSERT INTO ${getColumnTable(indexColumn)}
        (singletonId, ${sql.identifier(indexColumn.name)}, dispositionChainHash)
        VALUES (1, 0, ${genesis}) ON CONFLICT DO NOTHING`);
    }
    // A snapshot may have advanced the head before demand began. Genesis
    // still defines the earliest checkpoint for incremental resource reads.
    tx.update(actorEnrollment)
      .set(
        genesis === undefined
          ? { ready: true }
          : { ready: true, caughtUpThrough: 0, dispositionChainHash: genesis },
      )
      .run();
  },
);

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
export function makeActorEnrollment<R, KEY extends IEnrollingActor>(props: {
  db: IDb;
  indexColumn: AnySQLiteColumn<{ data: number }>;
  recoveryRegistry: IRecoveryRegistry<R>;
  storage: Pick<DurableObjectStorage, 'sync'>;
  genesis(): string | undefined;
  resources: Effect.Effect<
    {
      models: IAnyModels;
      seedSelection?: (tx: ITx, index: number) => void;
    },
    IEnrollmentError,
    R
  >;
  actor: KEY;
  ownerRepo: Effect.Effect<
    {
      readPage(
        cursor: IResourceBranchCursor | null,
      ): IEnrollmentRpc<IResourceBranchPage>;
    },
    IEnrollmentError,
    R
  >;
  serviceDelivery?: {
    actorChain: Effect.Effect<
      {
        initializeCheckpoint(input: {
          sourceKey: KEY;
          checkpoint: IResourceBranchCheckpoint;
        }): IEnrollmentRpc<void>;
        notifyReady(input: { sourceKey: KEY }): IEnrollmentRpc<void>;
        notifyInitializationFailed(props: {
          sourceKey: KEY;
          code: string;
        }): IEnrollmentRpc<void>;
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
  };
}) {
  const { db, recoveryRegistry, serviceDelivery } = props;
  const name = 'initializeActorProjection';
  const progress = () => db.select().from(actorEnrollment).get();

  /*
   * Actor enrollment stages owner resources until a final page can establish
   * the projection's first consistent view.
   *
   * 1. Read one page from the owner VersionRepo.
   * 2. Recheck the cursor and apply the page atomically.
   * 3. Confirm the local commit before using its checkpoint.
   */
  const importPage = Effect.fn('ActorEnrollment.importPage')(function* (
    cursor: IResourceBranchCursor | null,
  ) {
    // 1 — Fetch outside SQL. A partial import must remain invisible to snapshots.
    const { models, seedSelection } = yield* props.resources;
    const owner = yield* props.ownerRepo;
    const page = yield* Effect.promise(() => owner.readPage(cursor)).pipe(
      Effect.flatMap(readRpcEnvelope),
    );

    // 2 — Another attempt can advance or finish the import while this read waits.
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
            // Drop owner staging keys before seeding the Actor's actual selection.
            // Recovery must never observe an installed head without its initial rows.
            tx.delete(resourceChangeIndex).run();
            seedSelection?.(tx, page.checkpoint.caughtUpThrough);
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

    // 3 — A lost remote reply can then resume from these durable resources.
    yield* Effect.promise(() => props.storage.sync());
    return checkpoint;
  });

  /*
   * Each recovery pass imports at most one page.
   *
   * 1. Resume from the page cursor or completed import.
   * 2. For Service, initialize selected delivery and enroll for the owner suffix.
   * 3. Persist local readiness before notifying Service sockets.
   */
  const initialize = Effect.fn('ActorEnrollment.initialize')(function* () {
    // 1 — A committed final page lets a retry skip the entire import.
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
    // Owner snapshots cannot reconstruct prior authored Actor activity.
    const genesis = props.genesis();
    const checkpoint =
      genesis !== undefined
        ? { caughtUpThrough: 0, dispositionChainHash: genesis }
        : row.caughtUpThrough !== null && row.dispositionChainHash !== null
          ? {
              caughtUpThrough: row.caughtUpThrough,
              dispositionChainHash: row.dispositionChainHash,
            }
          : yield* importPage(cursor);
    if (checkpoint === null) return;

    // 2 — Service selected delivery must install both checkpoints before local readiness.
    // Aggregate sockets observe local readiness and subscription demand independently.
    if (serviceDelivery) {
      const actorChain = yield* serviceDelivery.actorChain;
      yield* Effect.promise(() =>
        actorChain.initializeCheckpoint({ sourceKey: props.actor, checkpoint }),
      ).pipe(Effect.flatMap(readRpcEnvelope));
      const versionChain = yield* serviceDelivery.versionChain;
      const { actorName, actorVersion, identity } = props.actor;
      yield* Effect.promise(() =>
        versionChain.enrollActorFromImportedCheckpoint({
          actorName,
          actorVersion,
          identity,
          checkpoint,
        }),
      ).pipe(Effect.flatMap(readRpcEnvelope));
    }

    // 3 — The separate notified flag keeps a lost notification retryable.
    yield* commitActorEnrollmentReady(db, props.indexColumn, genesis);
    yield* Effect.promise(() => props.storage.sync());
  });

  recoveryRegistry.register(
    name,
    Effect.gen(function* () {
      if (progress()?.notified) return;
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
      if (serviceDelivery) {
        const actorChain = yield* serviceDelivery.actorChain;
        yield* Effect.promise(() =>
          status.status === 'failed'
            ? actorChain.notifyInitializationFailed({
                sourceKey: props.actor,
                code: status.code,
              })
            : actorChain.notifyReady({ sourceKey: props.actor }),
        ).pipe(Effect.flatMap(readRpcEnvelope));
      }
      db.update(actorEnrollment).set({ notified: true }).run();
    }),
    () => progress()?.notified === false,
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
      if (progress() !== undefined) return;
      yield* Effect.sync(() => {
        db.insert(actorEnrollment)
          .values({ singletonId: 1 })
          .onConflictDoNothing()
          .run();
      }).pipe(recoveryRegistry.commitWithRecovery);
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
