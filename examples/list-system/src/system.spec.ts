import { it } from '@effect/vitest';
import { createNativeSystem } from '@zerospin/native/createNativeSystem';
import { expect, onTestFinished, vi } from 'vitest';

import { nativeSqliteFile } from '../../../packages/native/tests/nativeSqliteFile.ts';

import { system } from './system.ts';

it.each([
  { version: 0, when: 'before preflight', opens: [true] },
  { version: 1, when: 'before preflight', opens: [true] },
  { version: 2, when: 'before preflight', opens: [true] },
  { version: 0, when: 'before writable open', opens: [true, false] },
  { version: 1, when: 'before writable open', opens: [true, false] },
  { version: 2, when: 'before writable open', opens: [true, false] },
])(
  'rejects Native System history version $version $when with no registered Chains',
  async ({ version, when, opens }) => {
    const catalog = await nativeSqliteFile();
    const { db, sqlite3 } = catalog;
    const opensObserved: boolean[] = [];
    let exists = false;
    let before: Uint8Array | undefined;
    const replaceMarker = () => {
      sqlite3.exec(db, `PRAGMA user_version = ${version}`);
      before = sqlite3.serialize(db, 'main');
    };
    onTestFinished(() => {
      vi.unstubAllGlobals();
    });
    // Exercise the Native public entry point against a single SQLite catalog.
    // The host opens the same file twice in a successful preflight.
    vi.stubGlobal(
      '__zerospinSQLite',
      (request: {
        method: string;
        readOnly: boolean;
        id: number;
        sql: string;
        parameters: Parameters<typeof sqlite3.bind_collection>[1];
      }) => {
        const { method, id, sql } = request;
        switch (method) {
          case 'exists':
            return exists;
          case 'open':
            opensObserved.push(request.readOnly);
            if (exists && !request.readOnly) replaceMarker();
            exists = true;
            return db;
          case 'close':
            return;
          case 'exec':
            sqlite3.exec(id, sql);
            return { tables: [] };
          case 'prepare':
            return { id: sqlite3.statements(id, sql)[0], tables: [] };
          case 'bind':
            return sqlite3.bind_collection(id, request.parameters);
          case 'step':
            return { code: sqlite3.step(id), tables: [] };
          case 'row':
            return sqlite3.row(id);
          case 'columns':
            return sqlite3.column_names(id);
          case 'finalize':
            return sqlite3.finalize(id);
          case 'changes':
            return sqlite3.changes(id);
          case 'flush':
            return {};
          default:
            throw new Error('Unexpected Native SQLite operation ' + method);
        }
      },
    );
    const first = createNativeSystem(system);
    first.initialize({ systemId: 'sys_native', requireExistingStorage: false });
    first.dispose();

    if (when === 'before preflight') replaceMarker();
    opensObserved.length = 0;
    const candidate = createNativeSystem(system);
    expect(() =>
      candidate.initialize({
        systemId: 'sys_native',
        requireExistingStorage: true,
      }),
    ).toThrow('Native System command storage is incompatible');
    expect(opensObserved).toEqual(opens);
    expect(sqlite3.serialize(db, 'main')).toEqual(before);
  },
);
