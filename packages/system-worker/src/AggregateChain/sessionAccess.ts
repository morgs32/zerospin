import { readRpcEnvelope } from '@zerospin/core/utils/readRpcEnvelope';
import { makeZerospinError } from '@zerospin/error';
import * as Effect from 'effect/Effect';

import { AggregateChains } from '../repoServices/AggregateChains.js';

interface ISession {
  systemId: string;
  aggregateName: string;
  aggregateId: string;
  aggregateVersion: number;
  actorName: string;
  claims: Readonly<Record<string, unknown>>;
  sessionAccess?: boolean | undefined;
  grantId?: string | undefined;
  afterAggregateIndex?: number | undefined;
}

const readGrant = Effect.fn('AggregateChain.readGrant')(function* (
  props: ISession,
) {
  const { systemId, aggregateName, aggregateId, actorName, claims, grantId } =
    props;
  const userId = claims.userId;
  if (typeof userId !== 'string' || !userId) {
    return yield* makeZerospinError('session-access-revoked');
  }
  const chains = yield* AggregateChains;
  const chain = yield* chains.getRepo({
    key: { systemId, aggregateName, aggregateId },
  });
  return yield* Effect.promise(() =>
    chain.getSessionGrant({
      actorName,
      userId,
      ...(grantId === undefined ? {} : { grantId }),
    }),
  ).pipe(Effect.flatMap(readRpcEnvelope));
});

/** Authorize a new capability after the addressed release admitted the user. */
export const readSessionGrant = Effect.fn('readSessionGrant')(function* (
  props: ISession,
) {
  if (!props.sessionAccess) return undefined;
  const grant = yield* readGrant(props);
  if (grant.endedAt !== null) {
    return yield* makeZerospinError('session-access-revoked');
  }
  return grant.grantId;
});

export const requireSessionGrant = Effect.fn('requireSessionGrant')(function* (
  props: ISession,
) {
  if (props.grantId === undefined) {
    if (props.sessionAccess) {
      return yield* makeZerospinError('session-access-revoked');
    }
    return;
  }
  const grant = yield* readGrant(props);
  if (grant.endedAt !== null) {
    return yield* makeZerospinError('session-access-revoked');
  }
  if (
    props.afterAggregateIndex !== undefined &&
    props.afterAggregateIndex < grant.startedAt
  ) {
    return yield* makeZerospinError('session-grant-snapshot-required');
  }
});

export const readSessionCutoff = Effect.fn('readSessionCutoff')(function* (
  props: ISession,
) {
  if (props.grantId === undefined) return undefined;
  const grant = yield* readGrant(props);
  return grant.endedAt ?? undefined;
});
