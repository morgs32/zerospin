import { existsSync, readdirSync, symlinkSync } from 'node:fs';
import { join, resolve } from 'node:path';

import { expect, it } from 'vitest';

import { verifyAlphaConsumers } from './alpha-consumers.mjs';

it('rejects a full release conflict after SDK and CLI startup and removes both projects', () => {
  const version = '1.0.0-alpha.30';
  const packages = [
    '@zerospin/sdk',
    '@zerospin/cli',
    '@zerospin/storybook',
  ].map(name => ({ name }));
  const directories = [];
  const conflict = new Error('ERESOLVE');
  function npm(args, cwd) {
    directories.push(cwd);
    expect(readdirSync(cwd)).toEqual(['package.json']);
    const install = [
      'install',
      '--no-audit',
      '--no-fund',
      '--prefer-online',
      `@zerospin/sdk@${version}`,
      `@zerospin/cli@${version}`,
    ];
    if (directories.length === 1) {
      expect(args).toEqual(install);
      // Use the built SDK and CLI for their real startup checks.
      symlinkSync(resolve('node_modules'), join(cwd, 'node_modules'), 'dir');
      return;
    }
    expect(args).toEqual([...install, `@zerospin/storybook@${version}`]);
    throw conflict;
  }

  expect(() => verifyAlphaConsumers(packages, version, npm)).toThrow(conflict);
  expect(new Set(directories).size).toBe(2);
  for (const cwd of directories) expect(existsSync(cwd)).toBe(false);
});
