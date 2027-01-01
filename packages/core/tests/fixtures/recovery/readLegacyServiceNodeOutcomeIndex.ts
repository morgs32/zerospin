import { readServiceExecution } from '@zerospin/core/ServiceNode/readServiceNodeRecord';
import {
  serviceNodeTables,
  type IServiceNodeTables,
} from '@zerospin/core/ServiceNode/serviceNodeTables';
import { makeZerospinError } from '@zerospin/error';
import { and, eq, gt, isNotNull } from 'drizzle-orm';
import { alias } from 'drizzle-orm/sqlite-core';
import type { SqliteRemoteDatabase } from 'drizzle-orm/sqlite-proxy';
import { isEqual } from 'es-toolkit';

/** Only a contiguous original producer prefix with matching retained finals is resolved. */
export async function readServiceNodeOutcomeIndex(
  db: SqliteRemoteDatabase,
  nodeTables: IServiceNodeTables = serviceNodeTables,
  afterPushIndex = 0,
) {
  const original = nodeTables.commands;
  const selected = alias(original, 'selected');
  const submissions = await db
    .select({
      pushIndex: original.pushIndex,
      id: original.id,
      commandName: original.commandName,
      failure: original.failure,
      executedServiceIndex: original.executedServiceIndex,
      executedDispositionChainHash: original.executedDispositionChainHash,
      disposition: original.disposition,
      result: original.result,
      finalizedAt: original.finalizedAt,
      final: {
        serviceIndex: selected.serviceIndex,
        commandName: selected.commandName,
        dispositionChainHash: selected.dispositionChainHash,
        failure: selected.failure,
      },
    })
    .from(original)
    .leftJoin(
      selected,
      and(eq(selected.id, original.id), isNotNull(selected.serviceIndex)),
    )
    .where(gt(original.pushIndex, afterPushIndex))
    .orderBy(original.pushIndex);
  let outcomeIndex = afterPushIndex;
  for (const submission of submissions) {
    const outcome = readServiceExecution(submission);
    const { final } = submission;
    if (
      submission.pushIndex !== outcomeIndex + 1 ||
      final === null ||
      outcome === null
    ) {
      break;
    }
    if (
      final.commandName !== submission.commandName ||
      final.serviceIndex !== submission.executedServiceIndex ||
      final.dispositionChainHash !== submission.executedDispositionChainHash ||
      !isEqual(
        final.failure,
        outcome._tag === 'Failure' ? outcome.failure : null,
      )
    ) {
      throw makeZerospinError('node-outcome-conflict');
    }
    outcomeIndex = submission.pushIndex;
  }
  return outcomeIndex;
}
