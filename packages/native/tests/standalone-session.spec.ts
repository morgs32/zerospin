import { it } from '@effect/vitest';
import { sql } from 'drizzle-orm';
import { expect, onTestFinished, vi } from 'vitest';

import { makeNativeNodeDb } from '../src/makeNativeNodeDb.ts';
import { makeNativeStandaloneSession } from '../src/makeNativeStandaloneSession.ts';
import * as native from '../src/openNativeSqlite.ts';

import { localTeamSession } from './localTeamSession.ts';
import { nativeSqliteFile } from './nativeSqliteFile.ts';

async function standaloneFiles() {
  const files = {
    node: await nativeSqliteFile(),
    replica: await nativeSqliteFile(),
  };
  const present = new Set<string>();
  vi.spyOn(native, 'nativeSqliteExists').mockImplementation(name =>
    present.has(name),
  );
  const opened = vi
    .spyOn(native, 'openNativeSqlite')
    .mockImplementation((name, options) => {
      if (!options?.readOnly) present.add(name);
      if (name === 'standalone_node') return files.node;
      if (name.startsWith('session_')) return files.replica;
      throw new Error('Unexpected Native file ' + name);
    });
  onTestFinished(() => {
    vi.restoreAllMocks();
  });
  return { files, opened };
}

const identity = { userId: 'user_bob', organizationId: 'org_red' };
const configuration = { aggregateId: 'team_red', identity };
const props = { sessionDefinition: localTeamSession, configuration };
const message = { messageId: 'msg_first', body: 'Hello', attachments: [] };

/*
 * 1. Refuse a nonmember's message and commit membership.
 * 2. Interrupt the replica installation after message execution commits.
 * 3. Settle the pending original on reopen and advance exactly once.
 */
it('returns committed standalone snapshots and settles an interrupted submit once on reopen', async () => {
  const {
    files: { node, replica },
  } = await standaloneFiles();
  const first = await makeNativeStandaloneSession(props);
  onTestFinished(first.dispose);

  // 1 — The refused prediction must leave the first committed position available.
  expect(await first.submit('sendMessage', message)).toMatchObject({
    result: {
      _tag: 'Failure',
      failure: { code: 'sender-not-team-member' },
      resolution: null,
    },
    snapshot: { resources: { message: [] } },
  });
  expect(
    await first.submit('addTeamMember', { userId: 'user_bob' }),
  ).toMatchObject({
    result: { _tag: 'Success', resolution: { aggregateIndex: 1 } },
    snapshot: { resources: { membership: [{ userId: 'user_bob' }] } },
  });

  // 2 — Fail only the replica write that installs the resolution.
  replica.sqlite3.exec(
    replica.db,
    "CREATE TEMP TRIGGER interrupt_install BEFORE UPDATE OF aggregateIndex ON commands BEGIN SELECT RAISE(ABORT,'interrupted'); END",
  );
  await expect(first.submit('sendMessage', message)).rejects.toMatchObject({
    name: 'DrizzleQueryError',
    cause: { message: 'interrupted', code: 19 },
  });
  replica.sqlite3.exec(replica.db, 'DROP TRIGGER interrupt_install');
  await first.dispose();

  const readOutcomes = () =>
    makeNativeNodeDb(node).all(
      sql`SELECT aggregateIndex, pushIndex, disposition, result, finalizedAt FROM standaloneCommandOutcomes ORDER BY aggregateIndex`,
    );
  const evidence = await readOutcomes();
  expect(evidence).toMatchObject([
    {
      aggregateIndex: 1,
      pushIndex: 1,
      disposition: 'Success',
      result: 'null',
      finalizedAt: expect.any(Number),
    },
    {
      aggregateIndex: 2,
      pushIndex: 2,
      disposition: 'Success',
      result: 'null',
      finalizedAt: expect.any(Number),
    },
  ]);

  // 3 — A retry must leave the next index at three.
  const second = await makeNativeStandaloneSession(props);
  onTestFinished(second.dispose);
  expect(await readOutcomes()).toStrictEqual(evidence);
  expect(await second.readSubmissions({ limit: 1 })).toMatchObject([
    {
      pushIndex: 2,
      commandName: 'sendMessage',
      outcome: {
        _tag: 'Success',
        success: null,
        finalizedAt: expect.any(Date),
      },
    },
  ]);
  expect(
    await second.readSubmissions({ limit: 1, beforePushIndex: 2 }),
  ).toMatchObject([{ pushIndex: 1, commandName: 'addTeamMember' }]);

  expect(await second.snapshot()).toMatchObject({
    resources: { message: [{ id: 'msg_first', senderUserId: 'user_bob' }] },
  });
  expect(
    await second.submit('sendMessage', { ...message, messageId: 'msg_second' }),
  ).toMatchObject({
    result: { _tag: 'Success', resolution: { aggregateIndex: 3 } },
    snapshot: {
      resources: {
        message: [{ senderUserId: 'user_bob' }, { senderUserId: 'user_bob' }],
      },
    },
  });
});

it('rolls back the standalone result if its checkpoint cannot commit', async () => {
  const {
    files: { node },
  } = await standaloneFiles();
  const first = await makeNativeStandaloneSession(props);
  onTestFinished(first.dispose);
  const db = makeNativeNodeDb(node);
  const checkpoint = sql`SELECT aggregateIndex, dispositionChainHash FROM nodeMetadata`;
  const initial = await db.all(checkpoint);
  node.sqlite3.exec(
    node.db,
    "CREATE TEMP TRIGGER interrupt_final BEFORE UPDATE OF aggregateIndex ON nodeMetadata BEGIN SELECT RAISE(ABORT,'checkpoint'); END",
  );
  await expect(
    first.submit('addTeamMember', { userId: 'user_bob' }),
  ).rejects.toMatchObject({
    cause: { message: 'checkpoint' },
  });
  expect(await db.all(checkpoint)).toEqual(initial);
  expect(await db.all(sql`SELECT * FROM standaloneCommandOutcomes`)).toEqual(
    [],
  );
  node.sqlite3.exec(node.db, 'DROP TRIGGER interrupt_final');
  await first.dispose();
  const second = await makeNativeStandaloneSession(props);
  onTestFinished(second.dispose);
  expect(
    await db.all(
      sql`SELECT aggregateIndex, pushIndex, disposition, result FROM standaloneCommandOutcomes`,
    ),
  ).toEqual([
    { aggregateIndex: 1, pushIndex: 1, disposition: 'Success', result: 'null' },
  ]);
});

it.each([
  {
    name: 'a different organization',
    code: 'standalone-storage-identity-mismatch',
    configuration: {
      ...configuration,
      identity: { ...identity, organizationId: 'org_blue' },
    },
  },
  {
    name: 'a different address',
    code: 'standalone-storage-identity-mismatch',
    configuration: { ...configuration, aggregateId: 'team_blue' },
  },
  {
    name: 'a changed protected payload',
    code: 'node-command-identity-mismatch',
    configuration,
    fault:
      "UPDATE commands SET payload = replace(payload, 'user_bob', 'user_eve') WHERE commandName = 'sendMessage' AND pushIndex IS NOT NULL",
  },
  {
    name: 'the previous fixed outcome layout',
    code: 'node-storage-reset-required',
    configuration,
    fault: 'PRAGMA user_version = 24',
  },
  {
    name: 'a missing outcome column despite a current version',
    code: 'node-storage-upgrade-schema-mismatch',
    configuration,
    fault: 'ALTER TABLE standaloneCommandOutcomes DROP COLUMN result',
  },
  {
    name: 'a malformed stored execution outcome',
    code: 'node-command-outcome-invalid',
    configuration,
    fault:
      "UPDATE standaloneCommandOutcomes SET result = 'not JSON' WHERE aggregateIndex = 2",
  },
  {
    name: 'an execution result the authored contract rejects',
    code: 'node-command-outcome-invalid',
    configuration,
    fault:
      "UPDATE standaloneCommandOutcomes SET result = '42' WHERE aggregateIndex = 2",
  },
  {
    name: 'an execution failure that disagrees with its selected final',
    code: 'node-command-outcome-invalid',
    configuration,
    fault: `
      UPDATE standaloneCommandOutcomes
      SET disposition = 'Failure', result = '{"_tag":"ZerospinError","code":"execution-refused","message":"Refused","status":null,"extra":null}'
      WHERE aggregateIndex = 2;
      UPDATE commands
      SET failure = '{"_tag":"ZerospinError","code":"different-refusal","message":"Refused","status":null,"extra":null}'
      WHERE aggregateIndex = 2;
    `,
  },
  {
    name: 'a selected final without a stored execution outcome',
    code: 'node-command-outcome-invalid',
    configuration,
    fault: 'DELETE FROM standaloneCommandOutcomes WHERE aggregateIndex = 2',
  },
  {
    name: 'stored execution outcomes linked to the wrong originals',
    code: 'node-command-outcome-invalid',
    configuration,
    fault:
      'UPDATE standaloneCommandOutcomes SET pushIndex = pushIndex + 10; UPDATE standaloneCommandOutcomes SET pushIndex = 13 - pushIndex',
  },
  {
    name: 'a missing replica index',
    code: 'native-session-storage-reset-required',
    configuration,
    replicaFault: 'DROP INDEX commands_resolution',
  },
])('preserves a standalone backup on refusal for $name', async row => {
  const { files, opened } = await standaloneFiles();
  const first = await makeNativeStandaloneSession(props);
  onTestFinished(first.dispose);
  await first.submit('addTeamMember', { userId: 'user_bob' });
  await first.submit('sendMessage', message);
  await first.dispose();
  const { node, replica } = files;
  if (row.fault) node.sqlite3.exec(node.db, row.fault);
  if (row.replicaFault) replica.sqlite3.exec(replica.db, row.replicaFault);
  const backup = () => [
    node.sqlite3.serialize(node.db, 'main'),
    replica.sqlite3.serialize(replica.db, 'main'),
  ];
  const before = backup();
  opened.mockClear();
  await expect(
    makeNativeStandaloneSession({ ...props, configuration: row.configuration }),
  ).rejects.toMatchObject({ code: row.code });
  if (row.replicaFault || row.code.startsWith('node-storage-')) {
    expect(opened.mock.calls.every(([, options]) => options?.readOnly)).toBe(
      true,
    );
  }
  expect(backup()).toEqual(before);
});

it('restores both standalone files and continues with the bound sender', async () => {
  const { files } = await standaloneFiles();
  const session = await makeNativeStandaloneSession(props);
  onTestFinished(session.dispose);
  await session.submit('addTeamMember', { userId: 'user_bob' });
  expect(
    await session.submit('sendMessage', {
      ...message,
      senderUserId: undefined,
    }),
  ).toMatchObject({
    result: {
      _tag: 'Failure',
      failure: { code: 'session-protected-payload-field' },
      resolution: null,
    },
    snapshot: { resources: { message: [] } },
  });
  const sent = await session.submit('sendMessage', message);
  expect(sent).toMatchObject({
    result: { _tag: 'Success', resolution: { aggregateIndex: 2 } },
    snapshot: {
      resources: { message: [{ id: 'msg_first', senderUserId: 'user_bob' }] },
    },
  });
  await session.dispose();

  const { node, replica } = files;
  files.node = await nativeSqliteFile(node.sqlite3.serialize(node.db, 'main'));
  files.replica = await nativeSqliteFile(
    replica.sqlite3.serialize(replica.db, 'main'),
  );
  const restored = await makeNativeStandaloneSession(props);
  onTestFinished(restored.dispose);
  expect((await restored.snapshot()).resources).toEqual(
    sent.snapshot.resources,
  );
  expect(
    await restored.submit('sendMessage', {
      ...message,
      messageId: 'msg_second',
    }),
  ).toMatchObject({
    result: { _tag: 'Success', resolution: { aggregateIndex: 3 } },
    snapshot: {
      resources: {
        message: [{ senderUserId: 'user_bob' }, { senderUserId: 'user_bob' }],
      },
    },
  });
});
