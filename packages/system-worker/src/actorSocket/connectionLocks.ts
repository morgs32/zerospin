import type { IDb } from '@zerospin/core/drizzle/types';
import { sha256 } from '@zerospin/core/utils/sha256';
import { eq } from 'drizzle-orm';
import * as Effect from 'effect/Effect';

import { actorChainDbConfig } from '../actorVersionHistory/actorChainDbConfig.js';

import type { IAdmission, ILock, IState } from './types.js';

// Keep the exact admitted subset in SQLite, outside the bounded attachment.
// A replacement lock or altered admission must never inherit the earlier grant.
function binding(id: string, state: IAdmission, lock: ILock) {
  return sha256(
    JSON.stringify([
      id,
      state.ownerVersion,
      state.actorVersion,
      state.sessionName,
      state.issuedNodeId,
      state.claims,
      lock.modelNames,
      lock.contractVersions,
    ]),
  );
}
export function connectionLocks(db: IDb) {
  const table = actorChainDbConfig.schema.connectionLocks;
  const codec = actorChainDbConfig.tables.connectionLocks;
  const coordinates = {
    connectionId: table.connectionId,
    ownerVersion: table.ownerVersion,
    actorVersion: table.actorVersion,
  };
  function remove(id: string) {
    db.delete(table).where(eq(table.connectionId, id)).run();
  }
  const install = Effect.fn('ActorChain.installLock')(function* ({
    id,
    admission,
    lock,
  }: {
    id: string;
    admission: IAdmission;
    lock: ILock;
  }) {
    const { ownerVersion, actorVersion } = admission;
    const row = yield* codec.encodeRow({
      connectionId: id,
      ownerVersion,
      actorVersion,
      ...lock,
    });
    const state = {
      ...admission,
      binding: binding(id, admission, lock),
      phase: 'initializing' as const,
    };
    db.insert(table).values(row).run();
    return state;
  });
  function read(id: string, state: IState): ILock | null {
    const row = db.select().from(table).where(eq(table.connectionId, id)).get();
    if (
      !row ||
      row.ownerVersion !== state.ownerVersion ||
      row.actorVersion !== state.actorVersion
    ) {
      return null;
    }
    const result = Effect.runSyncExit(codec.decodeRow(row));
    if (
      result._tag === 'Failure' ||
      binding(id, state, result.value) !== state.binding
    ) {
      return null;
    }
    const { modelNames, contractVersions } = result.value;
    return { modelNames, contractVersions };
  }
  return {
    install,
    read,
    remove,
    find: (id: string) =>
      db
        .select(coordinates)
        .from(table)
        .where(eq(table.connectionId, id))
        .get(),
    list: () => db.select(coordinates).from(table).all(),
  };
}
