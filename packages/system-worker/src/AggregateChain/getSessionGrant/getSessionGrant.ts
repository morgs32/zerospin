import type { IDb } from '@zerospin/core/drizzle/types';
import { readRpcEnvelope } from '@zerospin/core/utils/readRpcEnvelope';
import { makeZerospinError, prettyUnknownFailure } from '@zerospin/error';
import * as Effect from 'effect/Effect';

import { getAggregateVersionRepo } from '../../AggregateVersionRepo/getAggregateVersionRepo.js';
import type { aggregateChainName } from '../aggregateChainName.js';
import {
  applySessionAccessTx,
  readCurrentSessionGrantId,
} from '../applySessionAccessTx.js';

export type ISessionGrantRequest = {
  actorName: string;
  userId: string;
  aggregateVersion: number;
} & (
  | { freshOpen: true; grantId?: never }
  | { grantId: string; freshOpen?: never }
);

/*
 * AggregateChain owns the grant shared across releases. The addressed
 * AggregateVersionRepo evaluates access against its own membership view.
 *
 * 1. Capture the current grant or its absence.
 * 2. Ask the addressed release for the access timestamp.
 * 3. Apply the decision only to the observed grant.
 */
export const getSessionGrant = Effect.fn('AggregateChain.getSessionGrant')(
  function* (props: {
    db: IDb;
    key: typeof aggregateChainName.keyCodec.Type;
    request: ISessionGrantRequest;
  }) {
    const { db, key, request } = props;
    const { actorName, userId, aggregateVersion, grantId } = request;

    // 1 — Only a fresh open can proceed without presenting the current ID.
    const expectedGrantId =
      readCurrentSessionGrantId(db, { actorName, userId }) ?? null;
    const freshOpen = request.freshOpen === true && grantId === undefined;
    if (!freshOpen && (!grantId || grantId !== expectedGrantId)) {
      return yield* makeZerospinError('session-access-revoked');
    }

    // 2 — An unavailable check leaves the existing grant untouched for retry.
    const repo = yield* getAggregateVersionRepo({
      key: { ...key, aggregateVersion },
    });
    const envelope = yield* Effect.tryPromise({
      try: () => repo.checkSessionAccess({ actorName, userId }),
      catch: cause =>
        makeZerospinError({
          code: 'session-access-unavailable',
          cause: prettyUnknownFailure(cause),
        }),
    });
    const accessSince = yield* readRpcEnvelope(envelope);

    // 3 — Commit any revocation before reporting it to the calling operation.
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
