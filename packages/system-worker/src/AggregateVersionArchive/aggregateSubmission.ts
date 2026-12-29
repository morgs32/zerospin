import { makeZerospinError } from '@zerospin/error';
import * as Schema from 'effect/Schema';

import { actorCommandIdentity } from '../actorCommandHistory/actorCommandIdentity.js';
import type { IEvaluatedAggregateCommand } from '../AggregateVersionChain/evaluatedAggregateCommand.js';

export function originalSessionPush(
  command: IEvaluatedAggregateCommand,
  aggregateVersion: number,
) {
  return command.kind === 'actor' &&
    command.origin === 'session' &&
    command.aggregateVersion === aggregateVersion
    ? command
    : null;
}

/** A replay still belongs in this release's user history. Only the originating release resolves the push. */
export function aggregateSubmission(
  command: IEvaluatedAggregateCommand,
  aggregateVersion: number,
) {
  if (
    command.kind !== 'actor' ||
    (command.origin !== 'session' && command.origin !== 'direct')
  ) {
    return null;
  }
  const { identity } = command.claims;
  if (!Schema.is(Schema.JsonObject)(identity)) {
    throw makeZerospinError('aggregate-submission-identity-invalid');
  }
  const push = originalSessionPush(command, aggregateVersion);
  return {
    actorName: command.actorName,
    identityKey: Schema.encodeSync(actorCommandIdentity)(identity),
    push: push ? { nodeId: push.nodeId, pushIndex: push.pushIndex } : null,
  };
}
