import { resolveModels } from '@zerospin/core/models/selectionModels';
import { resolveServiceActorVersion } from '@zerospin/core/serviceActor/getServiceActorVersion';
import { makeServiceSessionLockKey } from '@zerospin/core/serviceSession/make/makeServiceSessionLockKey';
import { makeServiceSessionSpec } from '@zerospin/core/serviceSession/make/makeServiceSessionSpec';
import type { IServiceSessionLock } from '@zerospin/core/serviceSession/ServiceSessionLockSchema';
import { System } from '@zerospin/core/system/System';
import { makeZerospinError } from '@zerospin/error';
import * as Effect from 'effect/Effect';

import { requireSupportedSessionLock } from '../../../../sessionLockValidation/requireSupportedSessionLock.js';

import { selectServiceLockMembers } from './selectServiceLockMembers.js';

/*
 * A Service session can narrow its Actor's declarations. Authentication
 * and the Actor's resource authorization run separately.
 *
 * 1. Resolve the exact Service and Actor releases.
 * 2. Select the requested public models and contracts.
 * 3. Compare the rebuilt lock with the submission.
 */
export const validateServiceSessionLock = Effect.fn(
  'ServiceAccessApi.validateServiceSessionLock',
)(function* (props: {
  serviceName: string;
  serviceVersion: number;
  sessionName: string;
  serviceSessionLock: IServiceSessionLock;
}) {
  const system = yield* System;
  const { serviceName, serviceVersion, sessionName, serviceSessionLock } =
    props;

  // 1 — Keep the submitted key for diagnostics even if the owner disappeared.
  const serviceSessionLockKey =
    yield* makeServiceSessionLockKey(serviceSessionLock);
  const versions = Object.hasOwn(system.services, serviceName)
    ? system.services[serviceName]?.releases
    : undefined;
  const serviceRelease =
    versions !== undefined && Object.hasOwn(versions, serviceVersion)
      ? versions[serviceVersion]
      : undefined;
  if (serviceRelease === undefined) {
    return yield* makeZerospinError({
      code: 'service-session-lock-unsupported',
      message:
        'The requested service definition owner is unavailable in the active System',
      extra: {
        serviceSession: { serviceName, sessionName },
        serviceSessionLockKey,
        definitionPath: `services.${serviceName}`,
        reason: 'owner-missing',
      },
    });
  }
  const actor = yield* resolveServiceActorVersion(
    { [serviceRelease.version]: serviceRelease },
    serviceSessionLock,
  );

  if (!actor.exposedModels || !actor.authentication || !actor.claimsSchema) {
    return yield* makeZerospinError('service-session-lock-unsupported');
  }
  // 2 — Every selected contract needs its exact read and mutation models.
  const { aggregateModels } = resolveModels(serviceRelease);
  const selection = yield* selectServiceLockMembers({
    aggregateModels,
    actor,
    lock: serviceSessionLock,
    lockKey: serviceSessionLockKey,
    serviceName,
  });
  const sessionSpec = makeServiceSessionSpec({
    kind: 'service',
    serviceName,
    serviceVersion,
    sessionName,
    actorName: actor.name,
    actorVersion: actor.version,
    identity: actor.authentication?.identity,
    claimsSchema: actor.claimsSchema,
    ...selection,
    aggregateModels,
    modelNames: Object.keys(selection.models).toSorted(),
  });

  // 3 — A matching key and version alone cannot prove the definition is unchanged.
  yield* requireSupportedSessionLock({
    expected: sessionSpec.serviceSessionLock,
    submitted: serviceSessionLock,
    refuse: definitionPath =>
      makeZerospinError({
        code: 'service-session-lock-unsupported',
        message:
          'The requested service definition lock does not match the running System definitions',
        extra: {
          serviceSession: { serviceName, sessionName },
          serviceSessionLockKey,
          definitionPath,
          reason:
            definitionPath === 'lock.sessionName'
              ? 'target-mismatch'
              : 'definition-mutated',
        },
      }),
  });
  return {
    serviceRelease,
    models: selection.models,
    serviceSessionLock: sessionSpec.serviceSessionLock,
    sessionSpec,
    actor,
  };
});
