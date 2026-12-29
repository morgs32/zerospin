import type { IAggregatePushResolution } from '@zerospin/core/aggregateSession/AggregatePushResolutionSchema';
import { AggregateSessionLockSchema } from '@zerospin/core/aggregateSession/AggregateSessionLockSchema';
import { AggregateActorFactsSchema } from '@zerospin/core/aggregateSession/sessionIdentityBindings';
import { sameSessionIdentity } from '@zerospin/core/identity/sameSessionIdentity';
import { makeZerospinError } from '@zerospin/error';
import * as Effect from 'effect/Effect';
import * as Schema from 'effect/Schema';
import { isEqual } from 'es-toolkit';

import { originalSessionPush } from '../AggregateVersionArchive/aggregateSubmission.js';

import type { aggregateVersionChainName } from './aggregateVersionChainName.js';
import type { IEvaluatedAggregateCommand } from './evaluatedAggregateCommand.js';

const Cursor = Schema.Int.check(Schema.isGreaterThanOrEqualTo(0));
export const PushResolutionRequest = Schema.Struct({
  systemId: Schema.NonEmptyString,
  nodeId: Schema.NonEmptyString,
  aggregateSessionLock: AggregateSessionLockSchema,
  claims: AggregateActorFactsSchema,
  afterPushIndex: Cursor,
  through: Cursor,
});

export function matchesPushBinding(
  key: typeof aggregateVersionChainName.keyCodec.Type,
  request: typeof PushResolutionRequest.Type,
) {
  const { systemId, aggregateSessionLock: lock, claims } = request;
  return (
    key.systemId === systemId &&
    key.aggregateName === lock.aggregateName &&
    key.aggregateVersion === lock.aggregateVersion &&
    key.aggregateId === claims.aggregateId &&
    isEqual(claims.identityBindings, lock.identityBindings)
  );
}

/** Live batches and Archive pages must prove the same original before resolving a Node push. */
export const resolveAggregatePushes = Effect.fn('resolveAggregatePushes')(
  function* (props: {
    key: typeof aggregateVersionChainName.keyCodec.Type;
    request: typeof PushResolutionRequest.Type;
    commands: readonly IEvaluatedAggregateCommand[];
  }) {
    const { key, request, commands } = props;
    const {
      nodeId,
      aggregateSessionLock: lock,
      claims,
      afterPushIndex,
      through,
    } = request;
    if (!matchesPushBinding(key, request)) {
      return yield* makeZerospinError('aggregate-push-binding-mismatch');
    }

    const resolutions: IAggregatePushResolution[] = [];
    let previous = 0;
    for (const row of commands) {
      const command = originalSessionPush(row, key.aggregateVersion);
      if (!command || command.nodeId !== nodeId) continue;
      if (
        command.aggregateName !== key.aggregateName ||
        command.aggregateId !== key.aggregateId ||
        command.actorName !== lock.origin.actorName ||
        command.actorVersion !== lock.origin.actorVersion ||
        command.sessionName !== lock.sessionName ||
        !sameSessionIdentity(command.claims, claims) ||
        !isEqual(command.claims.identityBindings, lock.identityBindings) ||
        !Object.hasOwn(lock.contracts, command.commandName) ||
        lock.contracts[command.commandName]?.version !== command.contractVersion
      ) {
        return yield* makeZerospinError('aggregate-push-binding-mismatch');
      }
      if (
        command.aggregateIndex <= previous ||
        command.aggregateIndex > through
      ) {
        return yield* makeZerospinError('aggregate-push-order-invalid');
      }
      previous = command.aggregateIndex;
      // A redelivered live batch may begin before the Node's durable outcomeIndex.
      if (command.pushIndex <= afterPushIndex && !resolutions.length) continue;
      if (command.pushIndex !== afterPushIndex + resolutions.length + 1) {
        return yield* makeZerospinError('aggregate-push-order-invalid');
      }
      resolutions.push({
        kind: command.kind,
        nodeId,
        id: command.id,
        commandName: command.commandName,
        contractVersion: command.contractVersion,
        payload: command.payload,
        aggregateId: command.aggregateId,
        aggregateName: command.aggregateName,
        aggregateVersion: command.aggregateVersion,
        actorName: command.actorName,
        actorVersion: command.actorVersion,
        identity: claims.identity,
        sessionName: command.sessionName,
        sessionId: command.sessionId,
        sessionIndex: command.sessionIndex,
        pushIndex: command.pushIndex,
        aggregateIndex: command.aggregateIndex,
        dispositionChainHash: command.dispositionChainHash,
        outcome: command.outcome,
      });
    }
    return resolutions;
  },
);
