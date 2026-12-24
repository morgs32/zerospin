import type { AggregateNodePushSchema } from '@zerospin/core/contracts/CommandSchema';
import { sameSessionIdentity } from '@zerospin/core/identity/sameSessionIdentity';
import { readRpcEnvelope } from '@zerospin/core/utils/readRpcEnvelope';
import { makeZerospinError } from '@zerospin/error';
import { makeFn } from '@zerospin/logger';
import * as Effect from 'effect/Effect';
import { isEqual } from 'es-toolkit';

import type { IAggregateProjectionKey } from '../../aggregateProjection/resolveAggregateProjectionView.js';
import { AggregateChains } from '../../repoServices/AggregateChains.js';
import type { IAggregateConnectionCapabilities } from '../connectionCapabilities.js';
import type { IAggregateSessionConnectionState } from '../connectionState.js';

/** Verify the authenticated session binding and the exact Node position acknowledged by AggregateChain. */
export const admitAggregateSessionCommand = makeFn(
  'AggregateSessionChain.admitAggregateSessionCommand',
)(function* (props: {
  command: typeof AggregateNodePushSchema.Type;
  admission: Extract<IAggregateSessionConnectionState, { phase: 'live' }>;
  capabilities: IAggregateConnectionCapabilities;
  key: Extract<IAggregateProjectionKey, { actorName: string }>;
}) {
  const { command, admission, capabilities, key } = props;
  if (
    command.aggregateId !== admission.aggregateId ||
    command.aggregateName !== admission.aggregateName ||
    command.aggregateVersion !== admission.aggregateVersion ||
    command.kind !== 'actor' ||
    command.actorName !== key.actorName ||
    command.actorVersion !== key.actorVersion ||
    !sameSessionIdentity(command.claims, admission.claims) ||
    command.sessionName !== admission.sessionName ||
    command.nodeId !== admission.nodeId ||
    (admission.issuedNodeId !== null &&
      command.nodeId !== admission.issuedNodeId)
  ) {
    return yield* makeZerospinError(
      'aggregate-session-command-identity-mismatch',
    );
  }
  if (
    !isEqual(
      command.claims.identityBindings,
      admission.claims.identityBindings,
    ) ||
    !Object.hasOwn(capabilities.contractVersions, command.commandName) ||
    capabilities.contractVersions[command.commandName] !==
      command.contractVersion
  ) {
    return yield* makeZerospinError(
      'aggregate-session-command-contract-unavailable',
    );
  }
  const chains = yield* AggregateChains;
  const chain = yield* chains.getRepo({ key });
  const acknowledgements = yield* Effect.promise(() =>
    chain.admitFromAggregateNode({
      // Reconnecting can change role or expiry. Never trust either from a push.
      commands: [{ ...command, claims: admission.claims }],
    }),
  ).pipe(Effect.flatMap(readRpcEnvelope));
  const acknowledgement = acknowledgements[0];
  if (acknowledgements.length !== 1 || acknowledgement === undefined) {
    return yield* makeZerospinError('node-admission-reply-mismatch');
  }
  return acknowledgement;
});
