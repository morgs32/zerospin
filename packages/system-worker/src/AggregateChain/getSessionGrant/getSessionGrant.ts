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

/** Capture the grant before yielding to the addressed release. A stale answer cannot replace it. */
export const getSessionGrant = Effect.fn('AggregateChain.getSessionGrant')(
  function* (props: {
    db: IDb;
    key: typeof aggregateChainName.keyCodec.Type;
    request: ISessionGrantRequest;
  }) {
    const { db, key, request } = props;
    const { actorName, userId, aggregateVersion, grantId } = request;
    const expectedGrantId =
      readCurrentSessionGrantId(db, { actorName, userId }) ?? null;
    const freshOpen = request.freshOpen === true && grantId === undefined;
    if (!freshOpen && (!grantId || grantId !== expectedGrantId)) {
      return yield* makeZerospinError('session-access-revoked');
    }
    const repo = yield* getAggregateVersionRepo({
      key: { ...key, aggregateVersion },
    });
    // A rejected call supplies no access decision. Preserve its cause for diagnostics
    // and leave the grant untouched so the same operation can retry.
    const envelope = yield* Effect.tryPromise({
      try: () => repo.checkSessionAccess({ actorName, userId }),
      catch: cause =>
        makeZerospinError({
          code: 'session-access-unavailable',
          cause: prettyUnknownFailure(cause),
        }),
    });
    const accessSince = yield* readRpcEnvelope(envelope);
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
