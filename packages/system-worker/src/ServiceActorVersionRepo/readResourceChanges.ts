import { createHmac, timingSafeEqual } from 'node:crypto';

import type { IDb } from '@zerospin/core/drizzle/types';
import { canonicalSessionIdentity } from '@zerospin/core/identity/sameSessionIdentity';
import type { IAnyModels } from '@zerospin/core/models/types';
import { serviceCheckpointView } from '@zerospin/core/serviceSession/serviceCheckpointView';
import type {
  IServiceResourceCursor,
  IServiceResourcePage,
  IServiceResourceRequest,
} from '@zerospin/core/serviceSession/ServiceResourceChangesSchema';
import type { IServiceSessionLock } from '@zerospin/core/serviceSession/ServiceSessionLockSchema';
import { readRpcEnvelope } from '@zerospin/core/utils/readRpcEnvelope';
import { sha256 } from '@zerospin/core/utils/sha256';
import { ensureZerospinError, makeZerospinError } from '@zerospin/error';
import { and, gt, inArray, lte, sql } from 'drizzle-orm';
import * as Effect from 'effect/Effect';
import { isEqual } from 'es-toolkit';

import { getLocalServiceVersionChain } from '../ownerOperations/releaseRepoNamespaces.js';
import {
  changeKeyQuery,
  encodeResourcePage,
  pageSize,
} from '../resourceBranch/readResourceChangePage.js';
import { validateServiceSessionLock } from '../ServiceAccessApi/authorize/authorizeServiceSession/validateServiceSessionLock/validateServiceSessionLock.js';
import { genesisDispositionChainHash } from '../serviceDispositionChainHash/serviceDispositionChainHash.js';
import { serviceProjectionDbConfig } from '../serviceProjection/serviceProjectionDbConfig.js';

import type { IServiceActorVersionKey } from './serviceActorVersionRepoName.js';

const { actorEnrollment, materializationHead, resourceChangeIndex } =
  serviceProjectionDbConfig.schema;

export type IServiceResourceRead = {
  serviceSessionLock: IServiceSessionLock;
  claims: Readonly<Record<string, unknown>>;
  request: IServiceResourceRequest;
};

/** Resolve the admitted Session view before paging the Service Actor's committed selection. */
export const readResourceChanges = Effect.fn(
  'ServiceActorVersionRepo.readResourceChanges',
)(function* ({
  db,
  key,
  input,
  signingKey,
}: {
  db: IDb;
  key: IServiceActorVersionKey;
  input: IServiceResourceRead;
  signingKey: Uint8Array;
}) {
  const { serviceSessionLock, claims, request } = input;
  if (
    serviceSessionLock.actorName !== key.actorName ||
    serviceSessionLock.actorVersion !== key.actorVersion ||
    !isEqual(claims.identity, key.identity)
  ) {
    return yield* makeZerospinError('projection-state-identity-mismatch');
  }
  const { models } = yield* validateServiceSessionLock({
    ...key,
    sessionName: serviceSessionLock.sessionName,
    serviceSessionLock,
  });
  const binding = sha256(canonicalSessionIdentity([key, serviceSessionLock]));
  const sign = (kind: 'view' | 'cursor', data: string) =>
    createHmac('sha256', signingKey)
      .update(JSON.stringify([kind, binding, data]))
      .digest('hex');
  if (
    'cursor' in request &&
    (!Object.hasOwn(models, request.cursor.modelName) ||
      !equalToken(
        request.cursor.binding,
        sign('cursor', cursorPosition(request.cursor)),
      ))
  ) {
    return yield* makeZerospinError('projection-resource-cursor-invalid');
  }

  const enrollment = db.select().from(actorEnrollment).get();
  const head = db.select().from(materializationHead).get();
  if (!enrollment?.ready || !head) {
    return yield* makeZerospinError('actor-initializing');
  }
  if ('afterIndex' in request && request.afterIndex !== null) {
    const { afterIndex: serviceIndex, dispositionChainHash, view } = request;
    if (
      enrollment.caughtUpThrough === null ||
      serviceIndex < enrollment.caughtUpThrough
    ) {
      return yield* makeZerospinError(
        'projection-checkpoint-before-enrollment',
      );
    }
    if (serviceIndex > head.serviceIndex) {
      return yield* makeZerospinError('projection-checkpoint-ahead');
    }
    const prefix = serviceCheckpointView(binding, {
      serviceIndex,
      dispositionChainHash,
    });
    if (!equalToken(view, prefix + sign('view', prefix))) {
      return yield* makeZerospinError('projection-resource-view-mismatch');
    }
    let expected = head.dispositionChainHash;
    if (serviceIndex < head.serviceIndex) {
      if (
        serviceIndex === enrollment.caughtUpThrough &&
        enrollment.dispositionChainHash !== null
      ) {
        expected = enrollment.dispositionChainHash;
      } else if (serviceIndex === 0) {
        expected = genesisDispositionChainHash();
      } else {
        const chain = yield* getLocalServiceVersionChain({ key });
        const evaluation = yield* Effect.promise(() =>
          chain.getEvaluatedCommand({ serviceIndex }),
        ).pipe(Effect.flatMap(readRpcEnvelope));
        if (evaluation?.serviceIndex !== serviceIndex) {
          return yield* makeZerospinError('projection-checkpoint-conflict');
        }
        expected = evaluation.dispositionChainHash;
      }
    }
    if (dispositionChainHash !== expected) {
      return yield* makeZerospinError('projection-checkpoint-conflict');
    }
  }
  const page = yield* Effect.try({
    try: () => capturePage({ db, models, request, binding, sign }),
    catch: error =>
      ensureZerospinError({ code: 'projection-resource-read-failed', error }),
  });
  return page;
});

function cursorPosition(cursor: Omit<IServiceResourceCursor, 'binding'>) {
  const { startedAtIndex, lastIndex, modelName, resourceId } = cursor;
  return JSON.stringify([startedAtIndex, lastIndex, modelName, resourceId]);
}

function equalToken(a: string, b: string) {
  return (
    a.length === b.length &&
    timingSafeEqual(Buffer.from(a, 'utf8'), Buffer.from(b, 'utf8'))
  );
}

function capturePage({
  db,
  models,
  request,
  binding,
  sign,
}: {
  db: IDb;
  models: IAnyModels;
  request: IServiceResourceRequest;
  binding: string;
  sign(kind: 'view' | 'cursor', data: string): string;
}) {
  const cursor = 'cursor' in request ? request.cursor : null;
  return db.transaction(tx => {
    const head = tx.select().from(materializationHead).get();
    if (!head) throw makeZerospinError('actor-initializing');
    const { serviceIndex, dispositionChainHash } = head;
    if (
      cursor &&
      (cursor.lastIndex > serviceIndex ||
        (cursor.startedAtIndex ?? 0) > serviceIndex)
    ) {
      throw makeZerospinError('projection-resource-cursor-invalid');
    }
    const startedAtIndex =
      'cursor' in request
        ? request.cursor.startedAtIndex
        : request.afterIndex === null
          ? serviceIndex
          : null;
    const { modelName, lastIndex, deleted } = resourceChangeIndex;
    // Keep SQLite on the page-order index when the lock selects one model.
    const allowed = inArray(sql`+${modelName}`, Object.keys(models));
    const changes =
      startedAtIndex !== null && (!cursor || cursor.lastIndex <= startedAtIndex)
        ? changeKeyQuery(
            tx,
            cursor,
            and(allowed, sql`${deleted} = 0`, lte(lastIndex, startedAtIndex)),
          ).all()
        : [];
    if (changes.length <= pageSize) {
      // A row staged from the initial view can leave before the next page.
      const base =
        'cursor' in request
          ? startedAtIndex
          : (request.afterIndex ?? startedAtIndex);
      const seek =
        cursor && (base === null || cursor.lastIndex > base) ? cursor : null;
      changes.push(
        ...changeKeyQuery(
          tx,
          seek,
          and(
            allowed,
            !seek && base !== null ? gt(lastIndex, base) : undefined,
          ),
          pageSize + 1 - changes.length,
        ).all(),
      );
    }
    const checkpoint = { serviceIndex, dispositionChainHash };
    return encodeResourcePage<IServiceResourcePage>({
      tx,
      models,
      changes,
      // An already committed row must be able to advance the read on its own.
      allowOversizedRow: true,
      page: (rows, next) => {
        if (next === null) {
          const prefix = serviceCheckpointView(binding, checkpoint);
          return {
            rows,
            cursor: null,
            checkpoint,
            view: prefix + sign('view', prefix),
          };
        }
        const cursor = { ...next, startedAtIndex };
        return {
          rows,
          cursor: {
            ...cursor,
            binding: sign('cursor', cursorPosition(cursor)),
          },
          checkpoint: null,
          view: null,
        };
      },
    });
  });
}
