import type { IExternalOperationPosition } from '@zerospin/core/contracts/CommandSchema';
import { readRpcEnvelope } from '@zerospin/core/utils/readRpcEnvelope';
import { makeZerospinError } from '@zerospin/error';
import * as Effect from 'effect/Effect';

import { getAggregateVersionRepo } from '../../AggregateVersionRepo/getAggregateVersionRepo.js';
import {
  awaitInvocationDelivery,
  evaluateForegroundCommand,
} from '../../externalOperations/evaluateForegroundCommand.js';
import { externalOperationAt } from '../../externalOperations/externalOperationAt.js';
import {
  readAdmittedExternalContinuation,
  type IAggregateContinuationHistory,
} from '../admitExternalContinuation.js';
import { aggregateChainDbConfig } from '../aggregateChainDbConfig.js';
import { executeCommand } from '../executeCommand/executeCommand.js';
import type { IAdmittedAggregateCommand } from '../types.js';

type ICommandPosition = Pick<
  Exclude<IAdmittedAggregateCommand, { origin: 'subscription' }>,
  'id' | 'aggregateIndex' | 'aggregateVersion'
>;

export const executeDirectCommand = Effect.fn(
  'AggregateChain.executeDirectCommand',
)(function* <E, R>(
  props: IAggregateContinuationHistory<E, R> & {
    admission: Effect.Effect<ICommandPosition, E, R>;
    callerLifetime?: ReadableStream<Uint8Array> | undefined;
    finalizeCommandOutbox: Parameters<
      typeof executeCommand
    >[0]['finalizeCommandOutbox'];
  },
) {
  const command = yield* props.admission;
  const evaluate = Effect.fn('AggregateChain.evaluateDirectCommand')(function* (
    position: ICommandPosition,
  ) {
    const { id, aggregateIndex, aggregateVersion } = position;
    const evaluated = yield* executeCommand({
      db: props.db,
      key: props.key,
      aggregateIndex,
      finalizeCommandOutbox: props.finalizeCommandOutbox,
    });
    if (
      evaluated.id !== id ||
      evaluated.aggregateIndex !== aggregateIndex ||
      evaluated.aggregateVersion !== aggregateVersion
    ) {
      return yield* makeZerospinError('aggregate-command-identity-mismatch');
    }
    return evaluated;
  });
  const settle = Effect.fn('AggregateChain.settleDirectCommand')(function* (
    position: IExternalOperationPosition,
    parent: ICommandPosition,
  ) {
    const { externalOperationOutbox, pendingExternalOperations } =
      aggregateChainDbConfig.schema;
    const repo = yield* getAggregateVersionRepo({
      key: { ...props.key, aggregateVersion: parent.aggregateVersion },
    });
    const submission = yield* awaitInvocationDelivery(
      () => {
        const pending = props.db
          .select({ enqueueIndex: pendingExternalOperations.enqueueIndex })
          .from(pendingExternalOperations)
          .where(externalOperationAt(pendingExternalOperations, position))
          .get();
        if (pending) return { ...pending, continuationAdmitted: false };
        const dispatch = props.db
          .select({ enqueueIndex: externalOperationOutbox.enqueueIndex })
          .from(externalOperationOutbox)
          .where(externalOperationAt(externalOperationOutbox, position))
          .get();
        return dispatch && { ...dispatch, continuationAdmitted: true };
      },
      Effect.promise(() => repo.inspectInvocation(position)).pipe(
        Effect.flatMap(readRpcEnvelope),
      ),
    );
    return yield* readAdmittedExternalContinuation(
      props,
      position,
      parent.aggregateIndex,
      submission,
    );
  });
  return yield* evaluateForegroundCommand(
    command,
    evaluate,
    settle,
    props.callerLifetime,
  );
});
