import type { IEvaluatedServiceCommand } from '@zerospin/core/contracts/evaluatedServiceCommand';
import type { IDb } from '@zerospin/core/drizzle/types';
import { makeZerospinError } from '@zerospin/error';
import { and, asc, eq, gt, lte } from 'drizzle-orm';
import * as Schema from 'effect/Schema';

import { decodeServiceHistoryCommand } from './readServiceCommandPage.js';
import { serviceVersionArchiveDbConfig } from './serviceVersionArchiveDbConfig.js';

const Cursor = Schema.Int.check(Schema.isGreaterThanOrEqualTo(0));
export const NodePushPageRequest = Schema.Struct({
  nodeId: Schema.NonEmptyString,
  afterPushIndex: Cursor,
  lastPushIndex: Cursor,
  through: Cursor,
});

/** Seek only this Node's published positions. Read one evaluation at a time to bound page memory. */
export function readNodePushPage(
  db: IDb<typeof serviceVersionArchiveDbConfig>,
  serviceVersion: number,
  request: typeof NodePushPageRequest.Type,
) {
  const { nodeId, afterPushIndex, lastPushIndex, through } = request;
  const { commands: storedCommands } = serviceVersionArchiveDbConfig.schema;
  const positions = db
    .select({
      pushIndex: storedCommands.pushIndex,
      serviceIndex: storedCommands.serviceIndex,
    })
    .from(storedCommands)
    .where(
      and(
        eq(storedCommands.nodeId, nodeId),
        eq(storedCommands.serviceVersion, serviceVersion),
        eq(storedCommands.origin, 'session'),
        gt(storedCommands.pushIndex, afterPushIndex),
        lte(storedCommands.pushIndex, lastPushIndex),
      ),
    )
    .orderBy(asc(storedCommands.pushIndex))
    .limit(65)
    .all();
  const commands: IEvaluatedServiceCommand[] = [];
  let bytes = 0;
  for (const position of positions) {
    if (position.pushIndex !== afterPushIndex + commands.length + 1) {
      throw makeZerospinError('service-push-order-invalid');
    }
    if (position.serviceIndex > through) return { commands, hasMore: false };
    // A push is indivisible. Return even an oversized first evaluation alone so the Node can advance.
    if (commands.length === 64 || bytes >= 1024 * 1024) {
      return { commands, hasMore: true };
    }
    const stored = db
      .select()
      .from(storedCommands)
      .where(eq(storedCommands.serviceIndex, position.serviceIndex))
      .get();
    const command = stored && decodeServiceHistoryCommand(stored);
    if (
      !command ||
      command.origin !== 'session' ||
      command.nodeId !== nodeId ||
      command.serviceVersion !== serviceVersion ||
      command.pushIndex !== position.pushIndex
    ) {
      throw makeZerospinError('service-version-archive-history-missing');
    }
    bytes += new TextEncoder().encode(JSON.stringify(command)).byteLength;
    if (commands.length && bytes > 1024 * 1024) {
      return { commands, hasMore: true };
    }
    commands.push(command);
  }
  if (afterPushIndex + commands.length !== lastPushIndex) {
    throw makeZerospinError('service-version-archive-history-missing');
  }
  return { commands, hasMore: false };
}
