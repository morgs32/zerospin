import { randomUUID } from 'node:crypto';
import fs from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { SYSTEM_WORKER_STORAGE_LAYOUT } from '@zerospin/core/system/ownerReleaseDeployment';
import { expect, it } from 'vitest';

import { openDevelopmentStorage } from '../dist/dev/openDevelopmentStorage.js';

it('replaces an incompatible development history only on explicit clean and preserves its ancestry and sibling Systems', async () => {
  await using fixture = await fs.mkdtempDisposable(
    join(tmpdir(), 'zerospin-foreground-storage-'),
  );
  const root = join(fixture.path, 'sys_chatroom');
  const directory = join(root, '.zerospin-histories');
  const generation = join(directory, '1');
  const previous = {
    systemName: 'chatroom',
    id: randomUUID(),
    replaced: [],
    workerLayout: 'foreground-external-attempts-v1',
  };
  const current = { ...previous, id: randomUUID(), replaced: [previous.id] };
  const options = {
    root,
    workerName: 'chatroom',
    systemName: 'chatroom',
    clean: false,
    sharedR2Root: undefined,
  };
  const historyFile = join(generation, 'history.json');
  const retained = join(generation, 'storage', 'retained');
  const sibling = join(fixture.path, 'sys_other', 'retained');
  await fs.mkdir(join(directory, '0'), { recursive: true });
  await fs.mkdir(join(generation, 'storage'), { recursive: true });
  await fs.mkdir(join(fixture.path, 'sys_other'), { recursive: true });
  await fs.writeFile(
    join(directory, '0', 'history.json'),
    JSON.stringify(previous),
  );
  await fs.writeFile(historyFile, JSON.stringify(current));
  await fs.writeFile(retained, 'chatroom');
  await fs.writeFile(sibling, 'other');

  await expect(openDevelopmentStorage(options)).rejects.toThrow(
    `SystemWorker storage requires ${SYSTEM_WORKER_STORAGE_LAYOUT}. Development history ${current.id} reported ${current.workerLayout}.`,
  );
  expect(await fs.readFile(historyFile, 'utf8')).toBe(JSON.stringify(current));
  expect(await fs.readFile(retained, 'utf8')).toBe('chatroom');

  await expect(
    openDevelopmentStorage({ ...options, clean: true, systemName: 'other' }),
  ).rejects.toThrow('does not match');
  await fs.writeFile(
    historyFile,
    JSON.stringify({ ...current, replaced: [randomUUID()] }),
  );
  await expect(
    openDevelopmentStorage({ ...options, clean: true }),
  ).rejects.toThrow('ancestry');
  expect(await fs.readFile(retained, 'utf8')).toBe('chatroom');

  await fs.writeFile(historyFile, JSON.stringify(current));
  const clean = await openDevelopmentStorage({ ...options, clean: true });
  expect(clean.history.replaced).toEqual([previous.id, current.id]);
  expect(clean.history.id).not.toBe(current.id);
  expect(await openDevelopmentStorage(options)).toEqual(clean);
  expect(await fs.readFile(historyFile, 'utf8')).toBe(JSON.stringify(current));
  await expect(fs.stat(retained)).rejects.toMatchObject({ code: 'ENOENT' });
  expect(await fs.readFile(sibling, 'utf8')).toBe('other');
});
