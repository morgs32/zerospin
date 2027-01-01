import {
  AggregateResourceRequestSchema,
  type IAggregateCheckpoint,
  type IAggregateResourcePage,
  type IAggregateResourceRequest,
} from '@zerospin/core/aggregateSession/AggregateResourceChangesSchema';
import type { IDb } from '@zerospin/core/drizzle/types';
import { canonicalSessionIdentity } from '@zerospin/core/identity/sameSessionIdentity';
import type { IAnyModels } from '@zerospin/core/models/types';
import { readRpcEnvelope } from '@zerospin/core/utils/readRpcEnvelope';
import { sha256 } from '@zerospin/core/utils/sha256';
import {
  ensureZerospinError,
  makeZerospinError,
  mapParseError,
} from '@zerospin/error';
import { and, gt, inArray, lte, sql } from 'drizzle-orm';
import * as Effect from 'effect/Effect';
import * as Schema from 'effect/Schema';
import { isEqual } from 'es-toolkit';

import type { IAggregateActorVersionKey } from '../AggregateActorExposedArchive/aggregateActorArchive.js';
import { requireSessionAccess } from '../AggregateChain/requireSessionAccess.js';
import { genesisDispositionChainHash } from '../aggregateDispositionChainHash/aggregateDispositionChainHash.js';
import { aggregateProjectionDbConfig } from '../aggregateProjection/aggregateProjectionDbConfig.js';
import { getLocalAggregateVersionChain } from '../ownerOperations/releaseRepoNamespaces.js';
import { resolveAggregateSessionModels } from '../ownerOperations/validateNativeActorSession.js';
import {
  changeKeyQuery,
  encodeResourcePage,
  pageSize,
} from '../resourceBranch/readResourceChangePage.js';
import type { IResourceBranchCursor } from '../resourceBranch/resourceBranch.js';
import { SessionAdmissionSchema } from '../SystemRepo/sessionWebSocketTickets/SessionAdmissionSchema.js';

const { materializationHead, resourceChangeIndex, actorEnrollment } =
  aggregateProjectionDbConfig.schema;

/** Bind trusted admission to this exact Actor Repo and Session declaration. */
export const resolveResourceAdmission = Effect.fn(
  'AggregateActorVersionRepo.resolveResourceAdmission',
)(function* (props: { key: IAggregateActorVersionKey; admission: unknown }) {
  const { key, admission: input } = props;
  const admission = yield* Schema.decodeUnknownEffect(SessionAdmissionSchema)(
    input,
    { onExcessProperty: 'error' },
  ).pipe(
    mapParseError({
      code: 'session-websocket-admission-invalid',
      prefix: 'Invalid Actor admission',
    }),
  );
  if (
    admission.kind !== 'aggregateActor' ||
    admission.aggregateName !== key.aggregateName ||
    admission.aggregateId !== key.aggregateId ||
    admission.aggregateVersion !== key.aggregateVersion ||
    admission.aggregateSessionLock.origin.actorName !== key.actorName ||
    admission.aggregateSessionLock.origin.actorVersion !== key.actorVersion
  ) {
    return yield* makeZerospinError('projection-state-owner-mismatch');
  }
  if (!isEqual(key.identity, admission.claims.identity)) {
    return yield* makeZerospinError('projection-state-identity-mismatch');
  }
  const models = yield* resolveAggregateSessionModels(admission);
  return { admission, models, view: aggregateResourceView(key, admission) };
});

export function aggregateResourceView(
  key: IAggregateActorVersionKey,
  admission: typeof SessionAdmissionSchema.Type & { kind: 'aggregateActor' },
) {
  return sha256(
    canonicalSessionIdentity([key, admission.aggregateSessionLock]),
  );
}

/** Decode and bind the entire request before activation. */
export const authorizeResourceRead = Effect.fn(
  'AggregateActorVersionRepo.authorizeResourceRead',
)(function* (props: {
  key: IAggregateActorVersionKey;
  admission: unknown;
  request: unknown;
}) {
  const { key, request: requested } = props;
  const { admission, models, view } = yield* resolveResourceAdmission(props);
  const request = yield* Schema.decodeUnknownEffect(
    AggregateResourceRequestSchema,
  )(requested, { onExcessProperty: 'error' }).pipe(
    mapParseError({
      code: 'projection-resource-request-invalid',
      prefix: 'Invalid resource request',
    }),
  );
  if ('cursor' in request) {
    const { cursor } = request;
    if (
      !Object.hasOwn(models, cursor.modelName) ||
      cursor.binding !== cursorBinding(view, cursor.startedAtIndex, cursor)
    ) {
      return yield* makeZerospinError('projection-resource-cursor-invalid');
    }
  }

  const access = requireSessionAccess({ ...key, claims: admission.claims });
  const minimumIndex = yield* access;
  return { key, models, request, view, access, minimumIndex };
});

/** Only the final page establishes a base for this exact selection and Session lock. */
export function aggregateCheckpointView(
  view: string,
  checkpoint: IAggregateCheckpoint,
) {
  return sha256(
    JSON.stringify([
      view,
      checkpoint.aggregateIndex,
      checkpoint.dispositionChainHash,
    ]),
  );
}

export const readResourceChanges = Effect.fn(
  'AggregateActorVersionRepo.readResourceChanges',
)(function* (props: {
  db: IDb;
  input: Effect.Success<ReturnType<typeof authorizeResourceRead>>;
}) {
  const { db, input } = props;
  const { key, models, request, view, minimumIndex, access } = input;
  // Older hashes are immutable in the addressed release's evaluated history.
  // An imported view has no selection changes before its enrollment checkpoint.
  if ('afterIndex' in request && request.afterIndex !== null) {
    const { afterIndex, dispositionChainHash } = request;
    const floor = db.select().from(actorEnrollment).get()?.caughtUpThrough;
    const head = db.select().from(materializationHead).get();
    if (floor == null || !head) {
      return yield* makeZerospinError('actor-initializing');
    }
    if (afterIndex < floor) {
      return yield* makeZerospinError(
        'projection-checkpoint-before-enrollment',
      );
    }
    if (afterIndex > head.aggregateIndex) {
      return yield* makeZerospinError('projection-checkpoint-ahead');
    }
    let expected = head.dispositionChainHash;
    if (afterIndex !== head.aggregateIndex) {
      if (afterIndex === 0) {
        expected = genesisDispositionChainHash();
      } else {
        const chain = yield* getLocalAggregateVersionChain({ key });
        const command = yield* Effect.promise(() =>
          chain.getEvaluatedCommand({ aggregateIndex: afterIndex }),
        ).pipe(Effect.flatMap(readRpcEnvelope));
        if (!command || command.aggregateIndex !== afterIndex) {
          return yield* makeZerospinError('projection-checkpoint-conflict');
        }
        expected = command.dispositionChainHash;
      }
    }
    if (expected !== dispositionChainHash) {
      return yield* makeZerospinError('projection-checkpoint-conflict');
    }
    if (
      request.view !==
      aggregateCheckpointView(view, {
        aggregateIndex: afterIndex,
        dispositionChainHash,
      })
    ) {
      return yield* makeZerospinError('projection-resource-view-mismatch');
    }
  }

  // A mutation after this transaction is part of the next page or live tail.
  const page = yield* Effect.try({
    try: () => capturePage({ db, models, request, view, minimumIndex }),
    catch: error =>
      ensureZerospinError({ code: 'projection-resource-read-failed', error }),
  });
  yield* access;
  return page;
});

function cursorBinding(
  view: string,
  startedAtIndex: number | null,
  key: IResourceBranchCursor,
) {
  return sha256(
    JSON.stringify([
      view,
      startedAtIndex,
      key.lastIndex,
      key.modelName,
      key.resourceId,
    ]),
  );
}

function capturePage(props: {
  db: IDb;
  models: IAnyModels;
  request: IAggregateResourceRequest;
  view: string;
  minimumIndex: number;
}) {
  const { db, models, request, view, minimumIndex } = props;
  const modelNames = Object.keys(models);
  const cursor = 'cursor' in request ? request.cursor : null;
  return db.transaction(tx => {
    const head = tx.select().from(materializationHead).get();
    if (!head || head.aggregateIndex < minimumIndex) {
      throw makeZerospinError('actor-initializing');
    }
    if (
      cursor &&
      (cursor.lastIndex > head.aggregateIndex ||
        (cursor.startedAtIndex ?? 0) > head.aggregateIndex)
    ) {
      throw makeZerospinError('projection-resource-cursor-invalid');
    }
    const checkpoint = {
      aggregateIndex: head.aggregateIndex,
      dispositionChainHash: head.dispositionChainHash,
    };
    const startedAtIndex =
      'cursor' in request
        ? request.cursor.startedAtIndex
        : request.afterIndex === null
          ? head.aggregateIndex
          : null;
    const { modelName, lastIndex, deleted } = resourceChangeIndex;
    // A one-model lock otherwise selects resource_change_identity then sorts
    // every old tombstone. Unary + keeps this filter out of SQLite index selection.
    const allowed = inArray(sql`+${modelName}`, modelNames);
    // Skip old exits in a fresh view. A staged row may leave after page one,
    // so even a fresh transfer needs the complete suffix after that first head.
    const changes =
      startedAtIndex !== null && (!cursor || cursor.lastIndex <= startedAtIndex)
        ? changeKeyQuery(
            tx,
            cursor,
            and(allowed, sql`${deleted} = 0`, lte(lastIndex, startedAtIndex)),
          ).all()
        : [];
    if (changes.length <= pageSize) {
      const base =
        'cursor' in request
          ? startedAtIndex
          : (request.afterIndex ?? startedAtIndex);
      const suffixCursor =
        cursor && (base === null || cursor.lastIndex > base) ? cursor : null;
      const range =
        !suffixCursor && base !== null ? gt(lastIndex, base) : undefined;
      changes.push(
        ...changeKeyQuery(
          tx,
          suffixCursor,
          and(allowed, range),
          pageSize + 1 - changes.length,
        ).all(),
      );
    }
    return encodeResourcePage<IAggregateResourcePage>({
      tx,
      models,
      changes,
      allowOversizedRow: false,
      page: (rows, next) =>
        next === null
          ? {
              rows,
              checkpoint,
              cursor: null,
              view: aggregateCheckpointView(view, checkpoint),
            }
          : {
              rows,
              checkpoint: null,
              view: null,
              cursor: {
                lastIndex: next.lastIndex,
                modelName: next.modelName,
                resourceId: next.resourceId,
                binding: cursorBinding(view, startedAtIndex, next),
                startedAtIndex,
              },
            },
    });
  });
}
