import type { IExternalOperationPosition } from '@zerospin/core/contracts/CommandSchema';
import { readRpcEnvelope } from '@zerospin/core/utils/readRpcEnvelope';
import { makeZerospinError } from '@zerospin/error';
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
import { executeCommand } from '../executeCommand/executeCommand.js';
import { serviceChainDbConfig } from '../serviceChainDbConfig.js';
import type { IServiceCommandOccurrence } from '../types.js';

type ICommandPosition = Pick<
  Exclude<IServiceCommandOccurrence, { origin: 'subscription' }>,
  'id' | 'serviceIndex' | 'serviceVersion'
>;

export const executeDirectCommand = Effect.fn(
  'ServiceChain.executeDirectCommand',
)(function* <E, R>(
  props: IServiceContinuationHistory<E, R> & {
    admission: Effect.Effect<ICommandPosition, E, R>;
    callerLifetime?: ReadableStream<Uint8Array> | undefined;
    executeCommandOutbox: Parameters<
      typeof executeCommand
    >[0]['executeCommandOutbox'];
  },
) {
  const command = yield* props.admission;
  const evaluate = Effect.fn('ServiceChain.evaluateDirectCommand')(function* (
    position: ICommandPosition,
  ) {
    const { id, serviceIndex, serviceVersion } = position;
    const evaluated = yield* executeCommand({
      db: props.db,
      key: props.key,
      serviceIndex,
      executeCommandOutbox: props.executeCommandOutbox,
    });
    if (
      evaluated.id !== id ||
      evaluated.serviceIndex !== serviceIndex ||
      evaluated.serviceVersion !== serviceVersion
    ) {
      return yield* makeZerospinError('service-command-identity-mismatch');
    }
    return evaluated;
  });
  const settle = Effect.fn('ServiceChain.settleDirectCommand')(function* (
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
