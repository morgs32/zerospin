import type { IDb } from '@zerospin/core/drizzle/types';
import { readRpcEnvelope } from '@zerospin/core/utils/readRpcEnvelope';
import { eq } from 'drizzle-orm';
import * as Effect from 'effect/Effect';

import {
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
  runForeground: (
    id: string,
  ) => Effect.Effect<ICommandPosition | undefined, E, R>;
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
  const settle = Effect.fn(function* (id: string, parent: ICommandPosition) {
    const admitted = yield* props.runForeground(id);
    if (admitted) return admitted;
    const { commands, finalizedPosition } = serviceChainDbConfig.schema;
    const retained = props.db
      .select({
        serviceIndex: commands.serviceIndex,
        serviceVersion: commands.serviceVersion,
      })
      .from(commands)
      .where(eq(commands.id, id))
      .get();
    if (retained) return retained;
    const compactedThrough =
      props.db.select().from(finalizedPosition).get()?.compactedThroughIndex ??
      0;
    return yield* findPublishedExternalCommand(
      id,
      parent.serviceIndex,
      compactedThrough,
      props.readPage,
    );
  });
  return yield* evaluateForegroundCommand(command, evaluate, settle);
});
