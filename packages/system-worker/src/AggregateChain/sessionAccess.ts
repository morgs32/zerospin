import type { ISystem, ISystemSpec } from '@zerospin/core/system/types';
import { readRpcEnvelope } from '@zerospin/core/utils/readRpcEnvelope';
import { makeZerospinError, prettyUnknownFailure } from '@zerospin/error';
import * as Effect from 'effect/Effect';

import type { IAggregateProjectionKey } from '../aggregateProjection/resolveAggregateProjectionView.js';
import { getAggregateVersionRepo } from '../AggregateVersionRepo/getAggregateVersionRepo.js';
import { AggregateChains } from '../repoServices/AggregateChains.js';

function unavailable(cause: unknown) {
  return makeZerospinError({
    code: 'session-access-unavailable',
    cause: prettyUnknownFailure(cause),
  });
}

interface ISession {
  systemId: string;
  aggregateName: string;
  aggregateId: string;
  aggregateVersion: number;
  actorName: string;
  claims: Readonly<Record<string, unknown>>;
}

/*
 * Only the addressed release can evaluate the Actor's current policy.
 * Its materialized index bounds the snapshot requested after this check.
 */
export const requireSessionAccess = Effect.fn('requireSessionAccess')(
  function* (props: ISession & { sessionAccess: boolean }) {
    const {
      sessionAccess,
      systemId,
      aggregateName,
      aggregateVersion,
      aggregateId,
      actorName,
      claims,
    } = props;
    if (!sessionAccess) return 0;
    const userId = claims.userId;
    if (typeof userId !== 'string' || !userId) {
      return yield* makeZerospinError('actor-capability-mismatch');
    }
    const repo = yield* getAggregateVersionRepo({
      key: { systemId, aggregateName, aggregateVersion, aggregateId },
    }).pipe(
      Effect.mapError(unavailable),
      Effect.catchDefect(cause => Effect.fail(unavailable(cause))),
    );
    const response = yield* Effect.tryPromise({
      try: () => repo.checkSessionAccess({ actorName, userId }),
      catch: unavailable,
    });
    const checkpoint = yield* readRpcEnvelope(response).pipe(
      Effect.mapError(unavailable),
    );
    if (checkpoint === null) {
      return yield* makeZerospinError('session-access-revoked');
    }
    if (!Number.isSafeInteger(checkpoint) || checkpoint < 0) {
      return yield* makeZerospinError('session-access-unavailable');
    }
    return checkpoint;
  },
);

/** Every attachment on this Actor projection shares the same release and user. */
export const requireProjectionSessionAccess = Effect.fn(
  'requireProjectionSessionAccess',
)(function* (props: {
  system: ISystem;
  key: Extract<IAggregateProjectionKey, { actorName: string }>;
}) {
  const { system, key } = props;
  const actor =
    system.aggregates[key.aggregateName]?.releases[key.aggregateVersion]
      ?.actors[key.actorName];
  if (!actor || actor.version !== key.actorVersion) {
    return yield* makeZerospinError('actor-capability-mismatch');
  }
  return yield* requireSessionAccess({
    ...key,
    claims: { userId: key.userId },
    sessionAccess: actor.sessionAccess !== undefined,
  });
});

/** Select policy from the addressed release, independently of the submitted command. */
export const requireRegisteredSessionAccess = Effect.fn(
  'requireRegisteredSessionAccess',
)(function* (props: {
  session: ISession & { actorVersion: number };
  spec: ISystemSpec;
}) {
  const { session, spec } = props;
  const { aggregateName, aggregateVersion, actorName, actorVersion } = session;
  const aggregate = spec.aggregates[aggregateName];
  const actor = aggregate?.actorVersions[actorName]?.[actorVersion];
  if (
    !actor ||
    aggregate?.releases[aggregateVersion]?.actors[actorName] !== actorVersion
  ) {
    return yield* makeZerospinError('node-admission-identity-mismatch');
  }
  return yield* requireSessionAccess({
    ...session,
    sessionAccess: actor.sessionAccess !== undefined,
  });
});

/** Bind the producer to the exact authenticated session or verify that binding. */
export const registerSessionNode = Effect.fn('registerSessionNode')(
  function* (props: {
    session: ISession & {
      actorVersion: number;
      sessionName: string;
    };
    node: { nodeId: string; create: boolean };
  }) {
    const { session, node } = props;
    const {
      systemId,
      aggregateName,
      aggregateId,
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
        aggregateVersion,
        actorName,
        actorVersion,
        claims,
        sessionName,
      }),
    ).pipe(Effect.flatMap(readRpcEnvelope));
  },
);
