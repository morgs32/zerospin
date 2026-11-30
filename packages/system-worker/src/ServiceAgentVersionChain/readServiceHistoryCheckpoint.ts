import type { IDb } from '@zerospin/core/drizzle/types';
import { makeZerospinError } from '@zerospin/error';
import { desc, eq } from 'drizzle-orm';

import { genesisDispositionChainHash } from '../serviceDispositionChainHash/serviceDispositionChainHash.js';

import { serviceAgentVersionChainDbConfig } from './serviceAgentVersionChainDbConfig.js';

/** Local immutable checkpoint reader used by the Service Agent history. */
export function readServiceHistoryCheckpoint(db: IDb, serviceIndex?: number) {
  if (
    serviceIndex !== undefined &&
    (!Number.isSafeInteger(serviceIndex) || serviceIndex < 0)
  ) {
    throw makeZerospinError('service-projection-checkpoint-invalid');
  }
  const initial = db
    .select()
    .from(serviceAgentVersionChainDbConfig.schema.initialCheckpoint)
    .get();
  if (initial && serviceIndex === initial.caughtUpThrough) {
    return { serviceIndex, dispositionChainHash: initial.dispositionChainHash };
  }
  const table = serviceAgentVersionChainDbConfig.schema.exposedCommands;
  const row = db
    .select({
      serviceIndex: table.serviceIndex,
      dispositionChainHash: table.dispositionChainHash,
    })
    .from(table)
    .where(
      serviceIndex === undefined
        ? undefined
        : eq(table.serviceIndex, serviceIndex),
    )
    .orderBy(desc(table.serviceIndex))
    .limit(1)
    .get();
  if (row === undefined) {
    if (initial && serviceIndex === undefined) {
      return {
        serviceIndex: initial.caughtUpThrough,
        dispositionChainHash: initial.dispositionChainHash,
      };
    }
    if (serviceIndex !== undefined) {
      throw makeZerospinError('service-projection-checkpoint-invalid');
    }
    return {
      serviceIndex: 0,
      dispositionChainHash: genesisDispositionChainHash(),
    };
  }
  if (
    !Number.isSafeInteger(row.serviceIndex) ||
    row.serviceIndex < 1 ||
    !/^[a-f0-9]{64}$/u.test(row.dispositionChainHash)
  ) {
    throw makeZerospinError('service-projection-checkpoint-invalid');
  }
  return row;
}
