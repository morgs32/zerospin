import type { ICommandResolution } from '@zerospin/core/contracts/CommandResolutionSchema';
import { sessionIdentity } from '@zerospin/core/identity/sameSessionIdentity';
import { serviceResolutionClaims } from '@zerospin/core/serviceSession/serviceResolutionClaims';
import { isEqual } from 'es-toolkit';

import type { IAggregateActorVersionKey } from '../AggregateActorExposedArchive/aggregateActorArchive.js';
import type { IEvaluatedAggregateCommand } from '../AggregateVersionChain/evaluatedAggregateCommand.js';
import type { IServiceActorVersionKey } from '../ServiceActorExposedArchive/serviceActorArchive.js';
import type { IEvaluatedServiceCommand } from '../ServiceVersionChain/evaluatedServiceCommand.js';

// The VersionRepo still has the admitted origin. The Actor Chain may receive
// this publication before the private original, which omits push coordinates.
export function aggregateCommandResolution(props: {
  key: IAggregateActorVersionKey;
  command: IEvaluatedAggregateCommand;
}): ICommandResolution | null {
  const { key, command } = props;
  if (
    command.origin === 'subscription' ||
    command.aggregateVersion !== key.aggregateVersion ||
    command.aggregateName !== key.aggregateName ||
    command.aggregateId !== key.aggregateId
  ) {
    return null;
  }
  return originalResolution({ key, command, recipient: sessionIdentity });
}

export function serviceCommandResolution(props: {
  key: IServiceActorVersionKey;
  command: IEvaluatedServiceCommand;
}): ICommandResolution | null {
  const { key, command } = props;
  if (
    command.origin === 'subscription' ||
    command.serviceVersion !== key.serviceVersion ||
    command.serviceName !== key.serviceName
  ) {
    return null;
  }
  return originalResolution({
    key,
    command,
    recipient: serviceResolutionClaims,
  });
}

function originalResolution(props: {
  key: IAggregateActorVersionKey | IServiceActorVersionKey;
  command: IEvaluatedAggregateCommand | IEvaluatedServiceCommand;
  recipient: (
    claims: Readonly<Record<string, unknown>>,
  ) => Readonly<Record<string, unknown>>;
}): ICommandResolution | null {
  const { key, command, recipient } = props;
  if (
    command.origin !== 'session' ||
    command.actorName !== key.actorName ||
    command.actorVersion !== key.actorVersion
  ) {
    return null;
  }
  const claims = recipient(command.claims);
  if (!isEqual(claims, recipient(key))) return null;
  const { nodeId, pushIndex, sessionName, outcome } = command;
  return {
    nodeId,
    pushIndex,
    sessionName,
    claims,
    failure: outcome._tag === 'Failure' ? outcome.failure : null,
  };
}
