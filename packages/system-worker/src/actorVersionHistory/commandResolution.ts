import type { ICommandResolution } from '@zerospin/core/contracts/CommandResolutionSchema';
import type { IEvaluatedServiceCommand } from '@zerospin/core/contracts/evaluatedServiceCommand';
import { serviceResolutionClaims } from '@zerospin/core/serviceSession/serviceResolutionClaims';
import { isEqual } from 'es-toolkit';

import type { IServiceActorVersionKey } from '../ServiceActorExposedArchive/serviceActorArchive.js';

// The Service VersionRepo carries the original's private outcome alongside selected delivery.
export function serviceCommandResolution(props: {
  key: IServiceActorVersionKey;
  command: IEvaluatedServiceCommand;
}): ICommandResolution | null {
  const { key, command } = props;
  if (
    command.origin !== 'session' ||
    command.serviceVersion !== key.serviceVersion ||
    command.serviceName !== key.serviceName ||
    command.actorName !== key.actorName ||
    command.actorVersion !== key.actorVersion
  ) {
    return null;
  }
  const claims = serviceResolutionClaims(command.claims);
  if (!isEqual(claims, serviceResolutionClaims(key))) return null;
  const { nodeId, pushIndex, sessionName, outcome } = command;
  return {
    nodeId,
    pushIndex,
    sessionName,
    claims,
    outcome,
  };
}
