import type { IDb } from '@zerospin/core/drizzle/types';
import { readRpcEnvelope } from '@zerospin/core/utils/readRpcEnvelope';
import { eq } from 'drizzle-orm';
import * as Effect from 'effect/Effect';

import {
  awaitInvocationDelivery,
  evaluateForegroundCommand,
  findPublishedExternalCommand,
} from '../../externalOperations/evaluateForegroundCommand.js';
import { getServiceVersionRepo } from '../../ServiceVersionRepo/getServiceVersionRepo.js';
import { executeCommandsThrough } from '../executeCommandsThrough/executeCommandsThrough.js';
import { serviceChainDbConfig } from '../serviceChainDbConfig.js';
import type { IServiceCommandOccurrence } from '../types.js';

type ICommandPosition = Pick<
  IServiceCommandOccurrence,
  'serviceIndex' | 'serviceVersion'
>;

export const executeDirectSystemCommand = Effect.fn(
  'ServiceChain.executeDirectSystemCommand',
)(function* <E, R>(props: {
  admission: Effect.Effect<ICommandPosition, E, R>;
  db: IDb<typeof serviceChainDbConfig>;
  key: { serviceName: string; systemId: string };
  executeCommandOutbox: Parameters<
    typeof executeCommandsThrough
  >[0]['executeCommandOutbox'];
  readPage: (page: {
    afterIndex: number;
    maxIndex: number;
  }) => Effect.Effect<
    { rows: readonly { row: IServiceCommandOccurrence; index: number }[] },
    E,
    R
  >;
}) {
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
    const repo = yield* getServiceVersionRepo({
      key: { ...props.key, serviceVersion: parent.serviceVersion },
    });
    yield* awaitInvocationDelivery(
      () =>
        props.db
          .select({
            admitted:
              serviceChainDbConfig.schema.externalOperationOutbox
                .continuationAdmitted,
          })
          .from(serviceChainDbConfig.schema.externalOperationOutbox)
          .where(
            eq(
              serviceChainDbConfig.schema.externalOperationOutbox
                .externalCommandId,
              id,
            ),
          )
          .get()?.admitted === false,
      Effect.promise(() => repo.inspectInvocation(id)).pipe(
        Effect.flatMap(readRpcEnvelope),
      ),
    );
    const retained = props.db
      .select({
        serviceIndex: serviceChainDbConfig.schema.commands.serviceIndex,
        serviceVersion: serviceChainDbConfig.schema.commands.serviceVersion,
      })
      .from(serviceChainDbConfig.schema.commands)
      .where(eq(serviceChainDbConfig.schema.commands.id, id))
      .get();
    if (retained) return retained;
    const compactedThrough =
      props.db
        .select()
        .from(serviceChainDbConfig.schema.finalizedPosition)
        .get()?.compactedThroughIndex ?? 0;
    return yield* findPublishedExternalCommand(
      id,
      parent.serviceIndex,
      compactedThrough,
      props.readPage,
    );
  });
  return yield* evaluateForegroundCommand(command, evaluate, settle);
});
