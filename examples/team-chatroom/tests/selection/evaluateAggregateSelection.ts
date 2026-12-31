import { makeZerospinError } from '@zerospin/error';
import * as Cause from 'effect/Cause';
import * as Effect from 'effect/Effect';
import * as Exit from 'effect/Exit';
import { isEqual } from 'es-toolkit';

import { readSelectionAssignment } from '../../../../packages/system-worker/src/commandOperations/selectionAssignments.ts';
import type { AggregateSelectionBatchSchema } from '../../../../packages/system-worker/src/commandOperations/selectionDelivery.ts';
import {
  selectionOutcomeError,
  verifySelectionOnService,
} from '../../../../packages/system-worker/src/commandOperations/selectionOutcome.ts';
import { admitAggregateSelection } from '../../../../packages/system-worker/src/ServiceChain/admitAggregateSelection.ts';
import { executeCommand } from '../../../../packages/system-worker/src/ServiceChain/executeCommand/executeCommand.ts';
import { readServiceCommand } from '../../../../packages/system-worker/src/ServiceChain/readServiceCommand.ts';

// Exercise the VersionRepo materialization and evidence path explicitly.
// The publisher RPC separately acknowledges the durable Chain assignment.
export const evaluateAggregateSelection = Effect.fn(
  'test.evaluateAggregateSelection',
)(function* (
  props: Parameters<typeof admitAggregateSelection>[0] &
    Pick<Parameters<typeof executeCommand>[0], 'executeCommandOutbox'>,
) {
  const { db, key, executeCommandOutbox, delivery } = props;
  const assignment = yield* admitAggregateSelection(props);
  const command = yield* executeCommand({
    db,
    key,
    serviceIndex: assignment.destinationIndex,
    executeCommandOutbox,
  }).pipe(Effect.mapError(selectionOutcomeError));
  const { binding } = assignment;
  const input = yield* verifySelectionOnService({
    binding,
    assignment,
    command,
  });
  if (!isEqual(input, delivery.input)) {
    return yield* makeZerospinError('selection-outcome-mismatch');
  }
  return assignment;
});

// Tests of ordered materialization can drive execution immediately after
// admission and collect the prefix their VersionRepo actually applied.
export const evaluateAggregateSelectionBatch = Effect.fn(
  'test.evaluateAggregateSelectionBatch',
)(function* (
  props: Omit<Parameters<typeof evaluateAggregateSelection>[0], 'delivery'> & {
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
  const applied: Effect.Success<
    ReturnType<typeof evaluateAggregateSelection>
  >[] = [];
  for (const input of inputs) {
    const result = yield* Effect.exit(
      evaluateAggregateSelection({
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
