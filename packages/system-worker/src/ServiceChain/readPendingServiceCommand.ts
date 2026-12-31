import type { IDb } from '@zerospin/core/drizzle/types';
import { makeZerospinError } from '@zerospin/error';
import { eq } from 'drizzle-orm';

import { serviceChainDbConfig } from './serviceChainDbConfig.js';

/** Read exactly the next Service command after the Chain's finalized prefix. */
export function readPendingServiceCommand(db: IDb, throughIndex?: number) {
  const { commands, finalizedPosition, admissionPosition } =
    serviceChainDbConfig.schema;
  const finalized = db
    .select()
    .from(finalizedPosition)
    .where(eq(finalizedPosition.singleton, 1))
    .get();
  const next = (finalized?.lastIndex ?? 0) + 1;
  const admitted = db
    .select()
    .from(admissionPosition)
    .where(eq(admissionPosition.singleton, 1))
    .get();
  if (next > Math.min(admitted?.lastIndex ?? 0, throughIndex ?? Infinity)) {
    return;
  }
  const row = db
    .select()
    .from(commands)
    .where(eq(commands.serviceIndex, next))
    .get();
  if (!row) throw makeZerospinError('service-admitted-command-missing');
  return row;
}
