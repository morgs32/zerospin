import type { IExternalOperationPosition } from '@zerospin/core/contracts/CommandSchema';
import { readRpcEnvelope } from '@zerospin/core/utils/readRpcEnvelope';
import * as Effect from 'effect/Effect';

import {
  awaitInvocationDelivery,
  evaluateForegroundCommand,
} from '../../externalOperations/evaluateForegroundCommand.js';
import { externalOperationAt } from '../../externalOperations/externalOperationAt.js';
import { getServiceVersionRepo } from '../../ServiceVersionRepo/getServiceVersionRepo.js';
import {
  readAdmittedExternalContinuation,
  type IServiceContinuationHistory,
} from '../admitExternalContinuation.js';
import { executeCommandsThrough } from '../executeCommandsThrough/executeCommandsThrough.js';
import { serviceChainDbConfig } from '../serviceChainDbConfig.js';
import type { IServiceCommandOccurrence } from '../types.js';

type ICommandPosition = Pick<
  IServiceCommandOccurrence,
  'serviceIndex' | 'serviceVersion'
>;

export const executeDirectSystemCommand = Effect.fn(
  'ServiceChain.executeDirectSystemCommand',
)(function* <E, R>(
  props: IServiceContinuationHistory<E, R> & {
    admission: Effect.Effect<ICommandPosition, E, R>;
    callerLifetime?: ReadableStream<Uint8Array> | undefined;
    executeCommandOutbox: Parameters<
      typeof executeCommandsThrough
    >[0]['executeCommandOutbox'];
  },
) {
  const command = yield* props.admission;
  const evaluate = Effect.fn(function* ({
    serviceIndex,
    serviceVersion,
  }: ICommandPosition) {
    yield* executeCommandsThrough({
      db: props.db,
      serviceIndex,
      executeCommandOutbox: props.executeCommandOutbox,
    });
    const repo = yield* getServiceVersionRepo({
      key: { ...props.key, serviceVersion },
    });
    return yield* Effect.promise(() =>
      repo.awaitEvaluatedCommand({ serviceIndex }),
    ).pipe(Effect.flatMap(readRpcEnvelope));
  });
  const settle = Effect.fn(function* (
    position: IExternalOperationPosition,
    parent: ICommandPosition,
  ) {
    const { externalOperationOutbox, pendingExternalOperations } =
      serviceChainDbConfig.schema;
    const repo = yield* getServiceVersionRepo({
      key: { ...props.key, serviceVersion: parent.serviceVersion },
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
      parent.serviceIndex,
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
