import type { IDb } from '@zerospin/core/drizzle/types';
import { readRpcEnvelope } from '@zerospin/core/utils/readRpcEnvelope';
import { eq } from 'drizzle-orm';
import * as Effect from 'effect/Effect';

import { getAggregateVersionRepo } from '../../AggregateVersionRepo/getAggregateVersionRepo.js';
import {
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
  runForeground: (
    id: string,
  ) => Effect.Effect<ICommandPosition | undefined, E, R>;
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
  const settle = Effect.fn(function* (id: string, parent: ICommandPosition) {
    const admitted = yield* props.runForeground(id);
    if (admitted) return admitted;
    const { commands, commandProgress } = aggregateChainDbConfig.schema;
    const retained = props.db
      .select({
        aggregateIndex: commands.aggregateIndex,
        aggregateVersion: commands.aggregateVersion,
      })
      .from(commands)
      .where(eq(commands.id, id))
      .get();
    if (retained) return retained;
    const compactedThrough =
      props.db.select().from(commandProgress).get()?.compactedThroughIndex ?? 0;
    return yield* findPublishedExternalCommand(
      id,
      parent.aggregateIndex,
      compactedThrough,
      props.readPage,
    );
  });
  return yield* evaluateForegroundCommand(command, evaluate, settle);
});
