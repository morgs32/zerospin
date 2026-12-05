import { makeTx } from '@zerospin/core/drizzle/make/makeTx';
import type { ITx } from '@zerospin/core/drizzle/types';
import { makeZerospinError, mapParseError } from '@zerospin/error';
import { desc, eq } from 'drizzle-orm';
import * as Schema from 'effect/Schema';
import { isEqual } from 'es-toolkit';

import type { IAggregateProjectionKey } from '../aggregateProjection/resolveAggregateProjectionView.js';
import {
  AggregateAgentExposedPublicationSchema,
  type IAggregateAgentExposedPublication,
  type IAggregateExposedPublication,
} from '../aggregateSessionChain/aggregateExposedPublication.js';

import { aggregateAgentVersionChainDbConfig } from './aggregateAgentVersionChainDbConfig.js';

/** Agent history stays local; Actor publications belong to AggregateActorHistory. */
export const appendExposedCommands = makeTx(
  'AggregateAgentVersionChain.appendExposedCommands',
)(function* (
  tx: ITx,
  props: {
    key: Extract<IAggregateProjectionKey, { agentName: string }>;
    sourceKey: IAggregateProjectionKey;
    commands: readonly (
      | IAggregateAgentExposedPublication
      | IAggregateExposedPublication
    )[];
  },
) {
  const { key, sourceKey, commands } = props;
  if (!isEqual(key, sourceKey)) {
    return yield* makeZerospinError('projection-history-source-mismatch');
  }
  const table = aggregateAgentVersionChainDbConfig.schema.exposedCommands;
  const initial = tx
    .select()
    .from(aggregateAgentVersionChainDbConfig.schema.initialCheckpoint)
    .get();
  if (initial === undefined) {
    return yield* makeZerospinError('agent-initial-checkpoint-missing');
  }
  let cursor =
    tx
      .select({ aggregateIndex: table.aggregateIndex })
      .from(table)
      .orderBy(desc(table.aggregateIndex))
      .limit(1)
      .get()?.aggregateIndex ?? initial.caughtUpThrough;
  for (const input of commands) {
    const command = yield* Schema.decodeUnknownEffect(
      Schema.toType(AggregateAgentExposedPublicationSchema),
    )(input, { onExcessProperty: 'error' }).pipe(
      mapParseError({
        code: 'exposed-command-invalid',
        prefix: 'Invalid Agent exposed command',
      }),
    );
    if (command.aggregateIndex <= cursor) {
      const retained = tx
        .select()
        .from(table)
        .where(eq(table.aggregateIndex, command.aggregateIndex))
        .get();
      if (
        retained === undefined ||
        !isEqual(
          yield* aggregateAgentVersionChainDbConfig.tables.exposedCommands.decodeRow(
            retained,
          ),
          command,
        )
      ) {
        return yield* makeZerospinError('exposed-command-conflict');
      }
      continue;
    }
    if (command.aggregateIndex !== cursor + 1) {
      return yield* makeZerospinError('exposed-command-index-gap');
    }
    tx.insert(table)
      .values(
        yield* aggregateAgentVersionChainDbConfig.tables.exposedCommands.encodeRow(
          command,
        ),
      )
      .run();
    cursor = command.aggregateIndex;
  }
});
