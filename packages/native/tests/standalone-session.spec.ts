import { it } from '@effect/vitest';
import { expect, onTestFinished, vi } from 'vitest';

import { usernameStorySessionDefinition } from '../../../examples/username/src/usernameStorySessionDefinition.ts';
import { makeNativeStandaloneSession } from '../src/makeNativeStandaloneSession.ts';
import * as native from '../src/openNativeSqlite.ts';

import { nativeSqliteFile } from './nativeSqliteFile.ts';

/*
 * 1. Refuse an update before the user exists and commit a creation.
 * 2. Interrupt the replica installation after the next execution commits.
 * 3. Settle the pending original on reopen and advance exactly once.
 */
it('returns committed standalone snapshots and settles an interrupted submit once on reopen', async () => {
  const node = await nativeSqliteFile();
  const replica = await nativeSqliteFile();
  const opened = vi
    .spyOn(native, 'openNativeSqlite')
    .mockImplementation(name => {
      if (name === 'standalone_node') return node;
      if (name.startsWith('session_')) return replica;
      throw new Error('Unexpected Native file ' + name);
    });
  onTestFinished(() => {
    opened.mockRestore();
  });
  const props = {
    sessionDefinition: usernameStorySessionDefinition,
    configuration: { aggregateId: 'profile' },
  };
  // 1 — A staging refusal leaves the first committed position available.
  const first = await makeNativeStandaloneSession(props);
  try {
    expect(
      await first.submit('updateUsername', { username: 'early' }),
    ).toMatchObject({
      result: {
        _tag: 'Failure',
        failure: { code: 'user-missing' },
        resolution: null,
      },
      snapshot: { resources: { user: [] } },
    });
    expect(await first.submit('createUser', { id: 'usr_user' })).toMatchObject({
      result: { _tag: 'Success', resolution: { aggregateIndex: 1 } },
      snapshot: { resources: { user: [{ id: 'usr_user', username: null }] } },
    });
    // 2 — Fail only the replica write that installs the resolution.
    replica.sqlite3.exec(
      replica.db,
      "CREATE TEMP TRIGGER interrupt_install BEFORE UPDATE OF aggregateIndex ON commands BEGIN SELECT RAISE(ABORT,'interrupted'); END",
    );
    await expect(
      first.submit('updateUsername', { username: 'Morgan' }),
    ).rejects.toMatchObject({
      name: 'DrizzleQueryError',
      cause: { message: 'interrupted', code: 19 },
    });
    replica.sqlite3.exec(replica.db, 'DROP TRIGGER interrupt_install');
  } finally {
    await first.dispose();
  }
  // 3 — Retrying the interrupted handoff must leave the next index at three.
  const second = await makeNativeStandaloneSession(props);
  try {
    expect(await second.snapshot()).toMatchObject({
      resources: { user: [{ id: 'usr_user', username: 'Morgan' }] },
    });
    expect(
      await second.submit('updateUsername', { username: 'reopened' }),
    ).toMatchObject({
      result: { _tag: 'Success', resolution: { aggregateIndex: 3 } },
      snapshot: {
        resources: { user: [{ id: 'usr_user', username: 'reopened' }] },
      },
    });
  } finally {
    await second.dispose();
  }
});
