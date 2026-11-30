import { makeZerospinError } from '@zerospin/error';
import * as Effect from 'effect/Effect';

import { getSystemSpec } from '../../getSystemSpec/getSystemSpec.js';
import { callActorRelease } from '../../ownerOperations/callActorRelease.js';
import {
  validateNativeAggregateActorSession,
  validateNativeServiceActorSession,
} from '../../ownerOperations/validateNativeActorSession.js';

import type { ISessionAdmission } from './SessionAdmissionSchema.js';

/** Resolve authored authority once at issuance; stored tickets never reconstruct executable declarations. */
export const validateSessionAdmission = Effect.fn(
  'SystemRepo.validateSessionAdmission',
)(function* (admission: ISessionAdmission) {
  const spec = yield* getSystemSpec();
  if (admission.kind === 'aggregateActor') {
    const { aggregateName, aggregateVersion } = admission;
    const { actorName, actorVersion } = admission.aggregateSessionLock.origin;
    if (
      spec.aggregates[aggregateName]?.releases[aggregateVersion]?.actors[
        actorName
      ] !== actorVersion
    ) {
      return yield* makeZerospinError('session-websocket-admission-invalid');
    }
    return yield* callActorRelease({
      release: { aggregateName, aggregateVersion },
      local: validateNativeAggregateActorSession(admission),
      remote: (worker, systemId) =>
        worker.validateAggregateActorSession(systemId, admission),
    });
  }
  const { serviceName, serviceVersion } = admission;
  const { actorName, actorVersion } = admission.serviceSessionLock;
  if (
    spec.services[serviceName]?.releases[serviceVersion]?.actors[actorName] !==
    actorVersion
  ) {
    return yield* makeZerospinError('session-websocket-admission-invalid');
  }
  yield* callActorRelease({
    release: { serviceName, serviceVersion },
    local: validateNativeServiceActorSession(admission),
    remote: (worker, systemId) =>
      worker.validateServiceActorSession(systemId, admission),
  });
});
