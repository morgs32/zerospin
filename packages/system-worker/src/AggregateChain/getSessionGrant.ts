import type { IDb } from '@zerospin/core/drizzle/types';
import { readRpcEnvelope } from '@zerospin/core/utils/readRpcEnvelope';
import { makeZerospinError } from '@zerospin/error';
import * as Effect from 'effect/Effect';

import { getAggregateVersionRepo } from '../AggregateVersionRepo/getAggregateVersionRepo.js';

import {
  applySessionAccessTx,
  readCurrentSessionGrant,
} from './applySessionAccessTx.js';

export type ISessionGrantRequest = {
  actorName: string;
  userId: string;
  aggregateVersion: number;
} & (
  | { freshOpen: true; grantId?: never }
  | { grantId: string; freshOpen?: never }
);

/** Capture the grant before yielding to the addressed release. A stale answer cannot replace it. */
export const getSessionGrant = Effect.fn('AggregateChain.getSessionGrant')(
  function* (
    db: IDb,
    key: { systemId: string; aggregateId: string; aggregateName: string },
    request: ISessionGrantRequest,
  ) {
    const { actorName, userId, aggregateVersion } = request;
    const expectedGrantId =
      readCurrentSessionGrant(db, request)?.grantId ?? null;
    const freshOpen =
      request.freshOpen === true && request.grantId === undefined;
    if (
      !freshOpen &&
      (!request.grantId || request.grantId !== expectedGrantId)
    ) {
      return yield* makeZerospinError('session-access-revoked');
    }
    const repo = yield* getAggregateVersionRepo({
      key: { ...key, aggregateVersion },
    });
    const accessSince = yield* Effect.tryPromise({
      try: () => repo.checkSessionAccess({ actorName, userId }),
      catch: () => makeZerospinError('session-access-unavailable'),
    }).pipe(Effect.flatMap(readRpcEnvelope));
    const grant = yield* applySessionAccessTx(db, {
      actorName,
      userId,
      expectedGrantId,
      freshOpen,
      accessSince,
    });
    if (grant === null) {
      return yield* makeZerospinError('session-access-revoked');
    }
    return { grantId: grant.grantId, startedAt: grant.startedAt };
  },
);
