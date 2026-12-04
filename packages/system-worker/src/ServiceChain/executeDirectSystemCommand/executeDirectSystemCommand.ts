import { readRpcEnvelope } from '@zerospin/core/utils/readRpcEnvelope';
import { eq } from 'drizzle-orm';
import * as Effect from 'effect/Effect';

import {
  awaitInvocationDelivery,
  evaluateForegroundCommand,
} from '../../externalOperations/evaluateForegroundCommand.js';
import { getServiceVersionRepo } from '../../ServiceVersionRepo/getServiceVersionRepo.js';
import {
  type IServiceContinuationHistory,
  readAdmittedExternalContinuation,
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
    id: `cmd_${string}`,
    parent: ICommandPosition,
  ) {
    const { externalOperationOutbox } = serviceChainDbConfig.schema;
    const repo = yield* getServiceVersionRepo({
      key: { ...props.key, serviceVersion: parent.serviceVersion },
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
