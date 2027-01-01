import type { AggregateNodePushSchema } from '@zerospin/core/contracts/CommandSchema';
import { sameSessionIdentity } from '@zerospin/core/identity/sameSessionIdentity';
import { readRpcEnvelope } from '@zerospin/core/utils/readRpcEnvelope';
import { makeZerospinError } from '@zerospin/error';
import * as Effect from 'effect/Effect';
import { isEqual } from 'es-toolkit';

import { getAggregateChain } from '../AggregateChain/getAggregateChain.js';
import type { IAggregateActorSessionAdmission } from '../ownerOperations/validateNativeActorSession.js';

import type { IAggregateActorVersionKey } from './aggregateActorVersionRepoName.js';

type IPush = typeof AggregateNodePushSchema.Type;

/** Only the verified Session, its exact contract lock and its bound Node can submit a push. */
export const admitPush = Effect.fn('AggregateSession.admitPush')(function* ({
  key,
  admission,
  nodeId,
  command,
}: {
  key: IAggregateActorVersionKey;
  admission: IAggregateActorSessionAdmission;
  nodeId: string;
  command: IPush;
}) {
  const { claims, aggregateSessionLock } = admission;
  const { contracts, sessionName } = aggregateSessionLock;
  if (
    command.aggregateId !== key.aggregateId ||
    command.aggregateName !== key.aggregateName ||
    command.aggregateVersion !== key.aggregateVersion ||
    command.actorName !== key.actorName ||
    command.actorVersion !== key.actorVersion ||
    !sameSessionIdentity(command.claims, claims) ||
    command.sessionName !== sessionName ||
    command.nodeId !== nodeId ||
    (admission.nodeId !== null && command.nodeId !== admission.nodeId)
  ) {
    return yield* makeZerospinError(
      'aggregate-session-command-identity-mismatch',
    );
  }
  if (
    !isEqual(command.claims.identityBindings, claims.identityBindings) ||
    !Object.hasOwn(contracts, command.commandName) ||
    contracts[command.commandName]?.version !== command.contractVersion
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
