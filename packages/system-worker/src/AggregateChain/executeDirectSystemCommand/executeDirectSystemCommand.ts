import type { IDb } from '@zerospin/core/drizzle/types';
import { readRpcEnvelope } from '@zerospin/core/utils/readRpcEnvelope';
import { eq } from 'drizzle-orm';
import * as Effect from 'effect/Effect';

import { getAggregateVersionRepo } from '../../AggregateVersionRepo/getAggregateVersionRepo.js';
import {
  awaitInvocationDelivery,
  evaluateForegroundCommand,
  findPublishedExternalCommand,
} from '../../externalOperations/evaluateForegroundCommand.js';
import { aggregateChainDbConfig } from '../aggregateChainDbConfig.js';
import { executeCommandsThrough } from '../executeCommandsThrough/executeCommandsThrough.js';
import type { IAdmittedAggregateCommand } from '../types.js';

type ICommandPosition = Pick<
  IAdmittedAggregateCommand,
  'aggregateIndex' | 'aggregateVersion'
>;

export const executeDirectSystemCommand = Effect.fn(
  'AggregateChain.executeDirectSystemCommand',
)(function* <E, R>(props: {
  admission: Effect.Effect<ICommandPosition, E, R>;
  db: IDb<typeof aggregateChainDbConfig>;
  key: { aggregateName: string; aggregateId: string; systemId: string };
  finalizeCommandOutbox: Parameters<
    typeof executeCommandsThrough
  >[0]['finalizeCommandOutbox'];
  readPage: (page: {
    afterIndex: number;
    maxIndex: number;
  }) => Effect.Effect<
    { rows: readonly { row: IAdmittedAggregateCommand; index: number }[] },
    E,
    R
  >;
}) {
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
    const repo = yield* getAggregateVersionRepo({
      key: { ...props.key, aggregateVersion: parent.aggregateVersion },
    });
    yield* awaitInvocationDelivery(
      () =>
        props.db
          .select({
            admitted:
              aggregateChainDbConfig.schema.externalOperationOutbox
                .continuationAdmitted,
          })
          .from(aggregateChainDbConfig.schema.externalOperationOutbox)
          .where(
            eq(
              aggregateChainDbConfig.schema.externalOperationOutbox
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
        aggregateIndex: aggregateChainDbConfig.schema.commands.aggregateIndex,
        aggregateVersion:
          aggregateChainDbConfig.schema.commands.aggregateVersion,
      })
      .from(aggregateChainDbConfig.schema.commands)
      .where(eq(aggregateChainDbConfig.schema.commands.id, id))
      .get();
    if (retained) return retained;
    const compactedThrough =
      props.db
        .select()
        .from(aggregateChainDbConfig.schema.commandProgress)
        .get()?.compactedThroughIndex ?? 0;
    return yield* findPublishedExternalCommand(
      id,
      parent.aggregateIndex,
      compactedThrough,
      props.readPage,
    );
  });
  return yield* evaluateForegroundCommand(command, evaluate, settle);
});
