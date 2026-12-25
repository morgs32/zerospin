import { requireUnexpired } from '@zerospin/core/actor/authorizeActor';
import { readRpcEnvelope } from '@zerospin/core/utils/readRpcEnvelope';
import { makeZerospinError, prettyUnknownFailure } from '@zerospin/error';
import * as Effect from 'effect/Effect';

import { getServiceVersionRepo } from './getServiceVersionRepo.js';

function unavailable(cause: unknown) {
  return makeZerospinError({
    code: 'session-access-unavailable',
    cause: prettyUnknownFailure(cause),
  });
}

/** Retained capabilities and sockets never retain permission to read the next page. */
export const requireServiceAccess = Effect.fn('requireServiceAccess')(
  function* (props: {
    systemId: string;
    serviceName: string;
    serviceVersion: number;
    actorName: string;
    actorVersion: number;
    claims: Readonly<Record<string, unknown>>;
    origin?: 'session' | 'direct';
  }) {
    const {
      systemId,
      serviceName,
      serviceVersion,
      actorName,
      actorVersion,
      claims,
      origin = 'session',
    } = props;
    yield* requireUnexpired(claims);
    const repo = yield* getServiceVersionRepo({
      key: { systemId, serviceName, serviceVersion },
    }).pipe(
      Effect.mapError(unavailable),
      Effect.catchDefect(cause => Effect.fail(unavailable(cause))),
    );
    yield* Effect.tryPromise({
      try: () =>
        repo.checkSessionAccess({ actorName, actorVersion, claims, origin }),
      catch: unavailable,
    }).pipe(Effect.flatMap(readRpcEnvelope));
    yield* requireUnexpired(claims);
  },
);
