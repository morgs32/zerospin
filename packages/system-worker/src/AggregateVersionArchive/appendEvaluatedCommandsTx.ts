import type { IEvaluatedAggregateCommand } from '@zerospin/core/contracts/evaluatedAggregateCommand';
import { makeTx } from '@zerospin/core/drizzle/make/makeTx';
import type { IDb, ITx } from '@zerospin/core/drizzle/types';
import { ensureZerospinError, makeZerospinError } from '@zerospin/error';
import * as Effect from 'effect/Effect';
import * as Schema from 'effect/Schema';
import { isEqual } from 'es-toolkit';

import {
  readAggregateArchiveTip,
  readLocalAggregateHistoryCommand,
} from '../AggregateVersionChain/aggregateHistoryStorage.js';
import {
  encodeAggregateEvaluatedCommandRow,
  originalSessionPush,
} from '../AggregateVersionChain/evaluatedAggregateCommand.js';

import {
  aggregateVersionArchiveDbConfig,
  nativeAggregateArchiveDbConfig,
} from './aggregateVersionArchiveDbConfig.js';

function isStorageFull(error: unknown) {
  let cause = error;
  while (cause instanceof Error && cause.cause instanceof Error) {
    cause = cause.cause;
  }
  return cause instanceof Error && /\bSQLITE_FULL\b/u.test(cause.message);
}

function archiveAppendFailure(error: unknown) {
  return isStorageFull(error)
    ? makeZerospinError('aggregate-version-archive-full')
    : ensureZerospinError({
        code: 'aggregate-version-archive-append-failed',
        error,
      });
}

/** Append evaluations and their original Node push positions in the same transaction. */
export const appendEvaluatedCommandsTx = makeTx(
  'AggregateVersionArchive.appendEvaluatedCommandsTx',
  archiveAppendFailure,
)(function* (
  tx: ITx<typeof aggregateVersionArchiveDbConfig>,
  props: {
    commands: readonly IEvaluatedAggregateCommand[];
    firstAggregateIndex: number;
    aggregateVersion: number;
  },
) {
  yield* Effect.try({
    try: () => {
      const { nodePushes } = aggregateVersionArchiveDbConfig.schema;
      const fresh = appendCommands(
        tx,
        aggregateVersionArchiveDbConfig,
        props.commands,
        props.firstAggregateIndex,
      );
      const encodePush = Schema.encodeSync(
        aggregateVersionArchiveDbConfig.tables.nodePushes.codec,
      );
      for (const command of fresh) {
        const push = originalSessionPush(command, props.aggregateVersion);
        if (!push) continue;
        const { aggregateIndex, nodeId, pushIndex } = push;
        tx.insert(nodePushes)
          .values(encodePush({ aggregateIndex, nodeId, pushIndex }))
          .run();
      }
    },
    catch: archiveAppendFailure,
  });
});

/** The Native System host synchronously publishes one trusted command to its single Archive. */
export function appendNativeEvaluatedCommandTx(
  db: IDb<typeof nativeAggregateArchiveDbConfig>,
  command: IEvaluatedAggregateCommand,
) {
  if (command.origin !== 'direct' || 'actorName' in command) {
    throw makeZerospinError('native-aggregate-command-invalid');
  }
  db.transaction(tx => {
    appendCommands(tx, nativeAggregateArchiveDbConfig, [command], 1);
  });
}

function appendCommands(
  tx:
    | ITx<typeof aggregateVersionArchiveDbConfig>
    | ITx<typeof nativeAggregateArchiveDbConfig>,
  config:
    | typeof aggregateVersionArchiveDbConfig
    | typeof nativeAggregateArchiveDbConfig,
  commands: readonly IEvaluatedAggregateCommand[],
  firstAggregateIndex: number,
) {
  const fresh: IEvaluatedAggregateCommand[] = [];
  let tip = readAggregateArchiveTip(config, tx, firstAggregateIndex);
  let previousIndex = 0;
  for (const command of commands) {
    const { aggregateIndex } = command;
    if (
      aggregateIndex < firstAggregateIndex ||
      aggregateIndex <= previousIndex
    ) {
      throw makeZerospinError('aggregate-version-archive-order-invalid');
    }
    previousIndex = aggregateIndex;
    if (aggregateIndex <= tip) {
      const retained = readLocalAggregateHistoryCommand(
        config,
        tx,
        aggregateIndex,
      );
      if (!isEqual(retained, command)) {
        throw makeZerospinError('aggregate-version-archive-command-mismatch');
      }
      continue;
    }
    if (aggregateIndex !== tip + 1) {
      throw makeZerospinError('aggregate-version-archive-history-gap');
    }
    const row = Schema.encodeSync(config.tables.commands.codec)(
      encodeAggregateEvaluatedCommandRow(command),
    );
    tx.insert(config.schema.commands).values(row).run();
    fresh.push(command);
    tip = aggregateIndex;
  }
  return fresh;
}
