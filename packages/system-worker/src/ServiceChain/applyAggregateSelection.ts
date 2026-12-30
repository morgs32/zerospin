import { makeZerospinError } from '@zerospin/error';
import * as Effect from 'effect/Effect';
import { isEqual } from 'es-toolkit';

import {
  selectionOutcomeError,
  verifySelectionOnService,
} from '../commandOperations/selectionOutcome.js';

import { admitAggregateSelection } from './admitAggregateSelection.js';
import { executeCommand } from './executeCommand/executeCommand.js';

// A lost reply can leave a durable assignment on either side of execution.
// Drive that exact position again before the source can reclaim its input.
export const applyAggregateSelection = Effect.fn(
  'ServiceChain.applyAggregateSelection',
)(function* (
  props: Parameters<typeof admitAggregateSelection>[0] &
    Pick<Parameters<typeof executeCommand>[0], 'executeCommandOutbox'>,
) {
  const { db, key, executeCommandOutbox, delivery, registered } = props;
  const assignment = yield* admitAggregateSelection(props);
  const command = yield* executeCommand({
    db,
    key,
    serviceIndex: assignment.destinationIndex,
    executeCommandOutbox,
  }).pipe(Effect.mapError(selectionOutcomeError));
  const { binding } = assignment;
  const { input, actorVersion } = yield* verifySelectionOnService({
    binding,
    assignment,
    command,
  });
  const release =
    registered.services[binding.serviceName]?.releases[binding.serviceVersion];
  if (
    !isEqual(input, delivery.input) ||
    actorVersion !== release?.actors.system
  ) {
    return yield* makeZerospinError('selection-outcome-mismatch');
  }
  return { ...assignment, applied: true as const };
});
