import { makeZerospinError } from '@zerospin/error';
import * as Effect from 'effect/Effect';

import { decodeCommandOutcomeColumns } from '../contracts/commandOutcomeColumns.ts';
import { resolveContractResult } from '../contracts/resultCodec.ts';
import { assertNodeCommandPayload } from '../Node/assertNodeCommandPayload.ts';

import type { AggregateNodeStorage } from './AggregateNodeStorage.ts';
import type { aggregateSubmissions } from './aggregateNodeTables.ts';
import { readAggregateNodeCommand } from './readAggregateNodeRecord.ts';

/** Resolve the stored payload against the original contract, even on an offline reopen. */
export function readAggregateSubmission(
  storage: AggregateNodeStorage,
  row: typeof aggregateSubmissions.$inferSelect,
  nodeId: string,
) {
  const original = readAggregateNodeCommand(row, nodeId, storage.definition);
  const contract = storage.sessionDefinition.contracts[original.commandName];
  assertNodeCommandPayload(contract, original);
  const outcome = decodeCommandOutcomeColumns(row);
  const { aggregateIndex, dispositionChainHash } = row;
  if (outcome === null) {
    if (aggregateIndex !== null || dispositionChainHash !== null) {
      throw makeZerospinError('node-outcome-conflict');
    }
  } else {
    if (
      !original.id ||
      row.failure !== null ||
      aggregateIndex === null ||
      !Number.isSafeInteger(aggregateIndex) ||
      aggregateIndex < 1 ||
      dispositionChainHash === null ||
      !/^[a-f0-9]{64}$/u.test(dispositionChainHash)
    ) {
      throw makeZerospinError('node-outcome-conflict');
    }
    if (outcome._tag === 'Success') {
      Effect.runSync(
        resolveContractResult(contract!, {
          ...original,
          result: outcome.success,
        }),
      );
    }
  }
  return {
    ...original,
    aggregateIndex,
    dispositionChainHash,
    outcome,
  };
}
