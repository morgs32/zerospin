import { AggregateActorFactsSchema } from '@zerospin/core/aggregateSession/sessionIdentityBindings';
import type { AggregateNodePushSchema } from '@zerospin/core/contracts/CommandSchema';
import { sameSessionIdentity } from '@zerospin/core/identity/sameSessionIdentity';
import { readRpcEnvelope } from '@zerospin/core/utils/readRpcEnvelope';
import { makeZerospinError } from '@zerospin/error';
import * as Effect from 'effect/Effect';
import * as Schema from 'effect/Schema';
import { isEqual } from 'es-toolkit';

import type { IAggregateActorVersionKey } from '../AggregateActorVersionRepo/aggregateActorVersionRepoName.js';
import { getAggregateChain } from '../AggregateChain/getAggregateChain.js';

type IPush = typeof AggregateNodePushSchema.Type;

/** Only the verified Session, its exact contract lock and its bound Node can submit a push. */
export const admitPush = Effect.fn('AggregateSession.admitPush')(function* ({
  key,
  state,
  lock,
  command,
}: {
  key: IAggregateActorVersionKey;
  state: {
    claims: Readonly<Record<string, unknown>>;
    nodeId: string;
    sessionName: string;
    issuedNodeId: string | null;
  };
  lock: { contractVersions: Readonly<Record<string, number>> };
  command: IPush;
}) {
  const { claims } = state;
  if (
    !Schema.is(AggregateActorFactsSchema)(claims) ||
    command.aggregateId !== key.aggregateId ||
    command.aggregateName !== key.aggregateName ||
    command.aggregateVersion !== key.aggregateVersion ||
    command.actorName !== key.actorName ||
    command.actorVersion !== key.actorVersion ||
    !sameSessionIdentity(command.claims, claims) ||
    command.sessionName !== state.sessionName ||
    command.nodeId !== state.nodeId ||
    (state.issuedNodeId !== null && command.nodeId !== state.issuedNodeId)
  ) {
    return yield* makeZerospinError(
      'aggregate-session-command-identity-mismatch',
    );
  }
  if (
    !isEqual(command.claims.identityBindings, claims.identityBindings) ||
    !Object.hasOwn(lock.contractVersions, command.commandName) ||
    lock.contractVersions[command.commandName] !== command.contractVersion
  ) {
    return yield* makeZerospinError(
      'aggregate-session-command-contract-unavailable',
    );
  }
  const chain = yield* getAggregateChain({ key });
  // The ticket supplies the current role and expiry, even for a retry after renewal.
  const replies = yield* Effect.promise(() =>
    chain.admitFromAggregateNode({ commands: [{ ...command, claims }] }),
  ).pipe(Effect.flatMap(readRpcEnvelope));
  if (replies.length !== 1 || !replies[0]) {
    return yield* makeZerospinError('node-admission-reply-mismatch');
  }
  return replies[0];
});
