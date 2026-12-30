import { randomUUID } from 'node:crypto';
import fs from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { SYSTEM_WORKER_STORAGE_LAYOUT } from '@zerospin/core/system/ownerReleaseDeployment';
import { expect, it } from 'vitest';

import { openDevelopmentStorage } from '../dist/dev/openDevelopmentStorage.js';

const prefix = join(tmpdir(), 'zerospin-storage-');
const first = {
  systemName: 'chatroom',
  id: randomUUID(),
  replaced: [],
  workerLayout: 'aggregate-recovery-v2-flat-outcome-v1-selection-v1',
};
const prior = { ...first, id: randomUUID(), replaced: [first.id] };
const current = { ...first, id: randomUUID(), replaced: [first.id, prior.id] };

async function seed(path: string, previous = prior, latest = current) {
  const root = join(path, 'sys_chatroom');
  const directory = join(root, '.zerospin-histories');
  const retained = join(directory, '2', 'storage', 'retained');
  const sibling = join(path, 'sys_other', 'retained');
  await fs.mkdir(join(path, 'sys_other'));
  await fs.writeFile(sibling, 'other');
  const histories: string[] = [];
  for (const [revision, history] of [first, previous, latest].entries()) {
    const generation = join(directory, String(revision));
    await fs.mkdir(join(generation, 'storage'), { recursive: true });
    const file = join(generation, 'history.json');
    await fs.writeFile(file, JSON.stringify(history));
    histories.push(file);
  }
  await fs.writeFile(retained, 'chatroom');
  const options = {
    root,
    workerName: 'chatroom',
    systemName: 'chatroom',
    clean: true,
    sharedR2Root: undefined,
  };
  const read = async () => ({
    generations: (await fs.readdir(directory)).sort(),
    histories: await Promise.all(
      histories.map(file => fs.readFile(file, 'utf8')),
    ),
    sibling: await fs.readFile(sibling, 'utf8'),
  });
  return { options, retained, read };
}

const other = randomUUID();
const repeated =
  'The development System history ancestry contains a repeated ID.';
const mismatch =
  'The development System history does not match its persistence directory.';
const ancestry =
  'The development System history ancestry does not match its retained generations.';
it.each([
  ['wrong System', prior, { ...current, systemName: 'other' }, mismatch],
  ['wrong generation', prior, { ...current, replaced: [first.id] }, mismatch],
  ['repeated ID', prior, { ...current, id: first.id }, repeated],
  ['wrong prior System', { ...prior, systemName: 'other' }, current, ancestry],
  ['wrong prior ID', { ...prior, id: other }, current, ancestry],
  ['wrong prior depth', { ...prior, replaced: [] }, current, ancestry],
  ['wrong prior lineage', { ...prior, replaced: [other] }, current, ancestry],
])('refuses clean with %s', async (_, previous, latest, message) => {
  await using temp = await fs.mkdtempDisposable(prefix);
  const { options, retained, read } = await seed(temp.path, previous, latest);
  const before = await read();
  await expect(openDevelopmentStorage(options)).rejects.toMatchObject({
    message,
  });
  expect(await read()).toEqual(before);
  expect(await fs.readFile(retained, 'utf8')).toBe('chatroom');
});

// 1. Refuse to open an incompatible history. 2. Clean explicitly and reopen.
it('replaces incompatible storage only on explicit clean, then reopens the same history', async () => {
  await using temp = await fs.mkdtempDisposable(prefix);
  const { options, retained, read } = await seed(temp.path);
  const before = await read();
  // 1. The refusal preserves every generation and its stored bytes.
  const open = { ...options, clean: false };
  await expect(openDevelopmentStorage(open)).rejects.toMatchObject({
    message: `SystemWorker storage requires ${SYSTEM_WORKER_STORAGE_LAYOUT}. Development history ${current.id} reported ${current.workerLayout}. Choose a fresh --state-dir to preserve existing state or use --clean to replace this System history.`,
  });
  expect(await read()).toEqual(before);
  expect(await fs.readFile(retained, 'utf8')).toBe('chatroom');

  // 2. Only this System gets a fresh generation, even after reopening.
  const clean = await openDevelopmentStorage(options);
  expect(clean.history.replaced).toEqual([first.id, prior.id, current.id]);
  expect(clean.history.replaced).not.toContain(clean.history.id);
  expect(await openDevelopmentStorage(open)).toEqual(clean);
  await expect(fs.stat(retained)).rejects.toMatchObject({ code: 'ENOENT' });
  expect(await read()).toEqual({
    ...before,
    generations: ['0', '1', '2', '3'],
  });
});
