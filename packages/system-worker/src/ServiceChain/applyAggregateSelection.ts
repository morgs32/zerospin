import { makeZerospinError } from '@zerospin/error';
import * as Cause from 'effect/Cause';
import * as Effect from 'effect/Effect';
import * as Exit from 'effect/Exit';
import { isEqual } from 'es-toolkit';

import { readSelectionAssignment } from '../commandOperations/selectionAssignments.js';
import type { AggregateSelectionBatchSchema } from '../commandOperations/selectionDelivery.js';
import {
  selectionOutcomeError,
  verifySelectionOnService,
} from '../commandOperations/selectionOutcome.js';

import { admitAggregateSelection } from './admitAggregateSelection.js';
import { executeCommand } from './executeCommand/executeCommand.js';
import { readServiceCommand } from './readServiceCommand.js';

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

// A later admission must wait for the preceding Service apply. A lost
// reply leaves that entry and its suffix with the source for retry.
export const applyAggregateSelectionBatch = Effect.fn(
  'ServiceChain.applyAggregateSelectionBatch',
)(function* (
  props: Omit<Parameters<typeof applyAggregateSelection>[0], 'delivery'> & {
    delivery: typeof AggregateSelectionBatchSchema.Type;
  },
) {
  const { delivery, ...chain } = props;
  const { source, binding, inputs } = delivery;
  // An assignment alone survives even a failed apply. At a batch boundary
  // recover its original outcome, including after Chain compaction.
  const first = inputs[0];
  if (first?._tag === 'Delta') {
    const { db, key } = chain;
    const previous = readSelectionAssignment({
      db,
      binding,
      sourceIndex: first.previousSourceIndex,
    });
    if (!previous) {
      return yield* makeZerospinError('selection-predecessor-mismatch');
    }
    const command = yield* readServiceCommand({
      db,
      key,
      serviceIndex: previous.destinationIndex,
    });
    if (!command?.outcome) {
      return yield* makeZerospinError('selection-outcome-missing');
    }
    if (command.id !== previous.id) {
      return yield* makeZerospinError('selection-outcome-mismatch');
    }
    if (command.outcome._tag !== 'Success') {
      return yield* makeZerospinError('selection-outcome-failed');
    }
  }
  const applied: Effect.Success<ReturnType<typeof applyAggregateSelection>>[] =
    [];
  for (const input of inputs) {
    const result = yield* Effect.exit(
      applyAggregateSelection({
        ...chain,
        delivery: { source, binding, input },
      }),
    );
    if (Exit.isFailure(result)) {
      if (!applied.length || Cause.hasInterrupts(result.cause)) {
        return yield* Effect.failCause(result.cause);
      }
      break;
    }
    applied.push(result.value);
  }
  return applied;
});
