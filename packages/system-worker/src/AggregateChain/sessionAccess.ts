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
}

const readGrant = Effect.fn('AggregateChain.readGrant')(function* (props: {
  session: ISession;
  access: { freshOpen: true } | { grantId: string };
}) {
  const { session, access } = props;
  const {
    systemId,
    aggregateName,
    aggregateVersion,
    aggregateId,
    actorName,
    claims,
  } = session;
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
      aggregateVersion,
      ...access,
    }),
  ).pipe(Effect.flatMap(readRpcEnvelope));
});

/** Authorize a new capability after the addressed release admitted the user. */
export const readSessionGrant = Effect.fn('readSessionGrant')(function* (
  props: ISession & { sessionAccess: boolean },
) {
  const { sessionAccess, ...session } = props;
  if (!sessionAccess) return undefined;
  const grant = yield* readGrant({ session, access: { freshOpen: true } });
  return grant.grantId;
});

export const requireSessionGrant = Effect.fn('requireSessionGrant')(function* (
  props: ISession & {
    grantId?: string | undefined;
    afterAggregateIndex?: number | undefined;
  },
) {
  const { grantId, afterAggregateIndex, ...session } = props;
  if (grantId === undefined) return;
  const grant = yield* readGrant({ session, access: { grantId } });
  if (
    afterAggregateIndex !== undefined &&
    afterAggregateIndex < grant.startedAt
  ) {
    return yield* makeZerospinError('session-grant-snapshot-required');
  }
});

/** Bind the producer to the exact authenticated session or verify that binding. */
export const registerSessionNode = Effect.fn('registerSessionNode')(
  function* (props: {
    session: ISession & {
      actorVersion: number;
      sessionName: string;
      grantId?: string;
    };
    node: { nodeId: string; create: boolean; aggregateIndex?: number };
  }) {
    const { session, node } = props;
    const {
      systemId,
      aggregateName,
      aggregateId,
      grantId,
      actorName,
      actorVersion,
      aggregateVersion,
      claims,
      sessionName,
    } = session;
    const chain = yield* (yield* AggregateChains).getRepo({
      key: { systemId, aggregateName, aggregateId },
    });
    return yield* Effect.promise(() =>
      chain.registerNode({
        ...node,
        ...(grantId === undefined ? {} : { grantId }),
        aggregateVersion,
        actorName,
        actorVersion,
        claims,
        sessionName,
      }),
    ).pipe(Effect.flatMap(readRpcEnvelope));
  },
);
