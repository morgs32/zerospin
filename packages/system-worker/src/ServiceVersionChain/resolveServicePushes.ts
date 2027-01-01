import { ActorFactsSchema } from '@zerospin/core/contracts/CommandSchema';
import type { IEvaluatedServiceCommand } from '@zerospin/core/contracts/evaluatedServiceCommand';
import type { IServicePushResolution } from '@zerospin/core/serviceSession/ServicePushResolutionSchema';
import { ServiceSessionLockSchema } from '@zerospin/core/serviceSession/ServiceSessionLockSchema';
import { makeZerospinError } from '@zerospin/error';
import * as Effect from 'effect/Effect';
import * as Schema from 'effect/Schema';
import { isEqual } from 'es-toolkit';

import type { serviceVersionChainName } from './serviceVersionChainName.js';

const Cursor = Schema.Int.check(Schema.isGreaterThanOrEqualTo(0));
export const PushResolutionRequest = Schema.Struct({
  systemId: Schema.NonEmptyString,
  nodeId: Schema.NonEmptyString,
  serviceSessionLock: ServiceSessionLockSchema,
  claims: ActorFactsSchema,
  afterPushIndex: Cursor,
  through: Cursor,
});

export function matchesPushBinding(
  key: typeof serviceVersionChainName.keyCodec.Type,
  request: typeof PushResolutionRequest.Type,
) {
  const { systemId, serviceSessionLock: lock } = request;
  return (
    key.systemId === systemId &&
    key.serviceName === lock.serviceName &&
    key.serviceVersion === lock.serviceVersion
  );
}

/** Check the immutable original before returning its evaluation to the submitting Node. */
export const resolveServicePushes = Effect.fn('resolveServicePushes')(
  function* (props: {
    key: typeof serviceVersionChainName.keyCodec.Type;
    request: typeof PushResolutionRequest.Type;
    commands: readonly IEvaluatedServiceCommand[];
  }) {
    const { key, request, commands } = props;
    const {
      nodeId,
      serviceSessionLock: lock,
      claims,
      afterPushIndex,
      through,
    } = request;
    if (!matchesPushBinding(key, request)) {
      return yield* makeZerospinError('service-push-binding-mismatch');
    }

    const identity = yield* Schema.decodeUnknownEffect(Schema.JsonObject)(
      claims.identity,
    ).pipe(
      Effect.mapError(() => makeZerospinError('service-push-binding-mismatch')),
    );
    const resolutions: IServicePushResolution[] = [];
    let previous = 0;
    for (const command of commands) {
      if (
        command.origin !== 'session' ||
        command.nodeId !== nodeId ||
        command.serviceName !== key.serviceName ||
        command.serviceVersion !== key.serviceVersion ||
        command.actorName !== lock.actorName ||
        command.actorVersion !== lock.actorVersion ||
        command.sessionName !== lock.sessionName ||
        !isEqual(command.claims.identity, identity) ||
        !Object.hasOwn(lock.contracts, command.commandName) ||
        lock.contracts[command.commandName]?.version !== command.contractVersion
      ) {
        return yield* makeZerospinError('service-push-binding-mismatch');
      }
      if (command.serviceIndex <= previous || command.serviceIndex > through) {
        return yield* makeZerospinError('service-push-order-invalid');
      }
      previous = command.serviceIndex;
      if (command.pushIndex !== afterPushIndex + resolutions.length + 1) {
        return yield* makeZerospinError('service-push-order-invalid');
      }
      resolutions.push({
        nodeId,
        id: command.id,
        commandName: command.commandName,
        contractVersion: command.contractVersion,
        payload: command.payload,
        serviceName: command.serviceName,
        serviceVersion: command.serviceVersion,
        actorName: command.actorName,
        actorVersion: command.actorVersion,
        identity,
        sessionName: command.sessionName,
        sessionId: command.sessionId,
        sessionIndex: command.sessionIndex,
        pushIndex: command.pushIndex,
        serviceIndex: command.serviceIndex,
        dispositionChainHash: command.dispositionChainHash,
        outcome: command.outcome,
      });
    }
    return resolutions;
  },
);
