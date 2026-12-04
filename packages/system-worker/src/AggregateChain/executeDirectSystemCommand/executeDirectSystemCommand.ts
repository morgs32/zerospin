import { readRpcEnvelope } from '@zerospin/core/utils/readRpcEnvelope';
import { eq } from 'drizzle-orm';
import * as Effect from 'effect/Effect';

import { getAggregateVersionRepo } from '../../AggregateVersionRepo/getAggregateVersionRepo.js';
import {
  awaitInvocationDelivery,
  evaluateForegroundCommand,
} from '../../externalOperations/evaluateForegroundCommand.js';
import {
  type IAggregateContinuationHistory,
  readAdmittedExternalContinuation,
} from '../admitExternalContinuation.js';
import { aggregateChainDbConfig } from '../aggregateChainDbConfig.js';
import { executeCommandsThrough } from '../executeCommandsThrough/executeCommandsThrough.js';
import type { IAdmittedAggregateCommand } from '../types.js';

type ICommandPosition = Pick<
  IAdmittedAggregateCommand,
  'aggregateIndex' | 'aggregateVersion'
>;

export const executeDirectSystemCommand = Effect.fn(
  'AggregateChain.executeDirectSystemCommand',
)(function* <E, R>(
  props: IAggregateContinuationHistory<E, R> & {
    admission: Effect.Effect<ICommandPosition, E, R>;
    callerLifetime?: ReadableStream<Uint8Array> | undefined;
    finalizeCommandOutbox: Parameters<
      typeof executeCommandsThrough
    >[0]['finalizeCommandOutbox'];
  },
) {
  const command = yield* props.admission;
  const evaluate = Effect.fn(function* ({
    aggregateIndex,
    aggregateVersion,
  }: ICommandPosition) {
    yield* executeCommandsThrough({
      db: props.db,
      aggregateIndex,
      finalizeCommandOutbox: props.finalizeCommandOutbox,
    });
    const repo = yield* getAggregateVersionRepo({
      key: { ...props.key, aggregateVersion },
    });
    return yield* Effect.promise(() =>
      repo.awaitEvaluatedCommand({ aggregateIndex }),
    ).pipe(Effect.flatMap(readRpcEnvelope));
  });
  const settle = Effect.fn(function* (
    id: `cmd_${string}`,
    parent: ICommandPosition,
  ) {
    const { externalOperationOutbox } = aggregateChainDbConfig.schema;
    const repo = yield* getAggregateVersionRepo({
      key: { ...props.key, aggregateVersion: parent.aggregateVersion },
    });
    const submission = yield* awaitInvocationDelivery(
      () =>
        props.db
          .select({
            enqueueIndex: externalOperationOutbox.enqueueIndex,
            continuationAdmitted: externalOperationOutbox.continuationAdmitted,
          })
          .from(externalOperationOutbox)
          .where(eq(externalOperationOutbox.externalCommandId, id))
          .get(),
      Effect.promise(() => repo.inspectInvocation(id)).pipe(
        Effect.flatMap(readRpcEnvelope),
      ),
    );
    return yield* readAdmittedExternalContinuation(
      props,
      id,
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
