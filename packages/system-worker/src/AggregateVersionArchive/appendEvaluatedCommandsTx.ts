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
  type IEvaluatedAggregateCommand,
} from '../AggregateVersionChain/evaluatedAggregateCommand.js';

import { aggregateSubmission } from './aggregateSubmission.js';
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

/** Append evaluations and their lookup positions in the same transaction. */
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
      const { nodePushes, actorSubmissions } =
        aggregateVersionArchiveDbConfig.schema;
      const fresh = appendCommands(
        tx,
        aggregateVersionArchiveDbConfig,
        props.commands,
        props.firstAggregateIndex,
      );
      for (const command of fresh) {
        const submission = aggregateSubmission(command, props.aggregateVersion);
        if (!submission) continue;
        const { actorName, identityKey, push } = submission;
        const { aggregateIndex } = command;
        tx.insert(actorSubmissions)
          .values({ aggregateIndex, actorName, identityKey })
          .run();
        if (push) {
          tx.insert(nodePushes)
            .values({ aggregateIndex, ...push })
            .run();
        }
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
  if (command.kind !== 'actor' || command.origin !== 'system') {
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
