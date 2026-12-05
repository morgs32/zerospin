import type { IExternalOperationPosition } from '@zerospin/core/contracts/CommandSchema';
import { and, eq } from 'drizzle-orm';
import type { AnySQLiteColumn } from 'drizzle-orm/sqlite-core';

/** Locate one emitted operation in the bound Chain or pinned release. */
export function externalOperationAt(
  table: {
    parentCommandId: AnySQLiteColumn<{ data: string | null }>;
    operationIndex: AnySQLiteColumn<{ data: number | null }>;
  },
  position: IExternalOperationPosition,
) {
  return and(
    eq(table.parentCommandId, position.parentCommandId),
    eq(table.operationIndex, position.operationIndex),
  );
}
