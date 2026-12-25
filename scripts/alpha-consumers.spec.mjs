import {
  existsSync,
  mkdirSync,
  readdirSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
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
      // Simulate npm's package links and executable shim for the built CLI.
      const modules = join(cwd, 'node_modules');
      mkdirSync(join(modules, '.bin'), { recursive: true });
      mkdirSync(join(modules, '@zerospin'));
      for (const name of ['sdk', 'cli']) {
        symlinkSync(
          resolve('packages', name),
          join(modules, '@zerospin', name),
          'dir',
        );
      }
      writeFileSync(
        join(modules, '.bin', 'zerospin'),
        [
          '#!/bin/sh',
          'exec node "$(dirname "$0")/../@zerospin/cli/dist/cli.js" "$@"',
          '',
        ].join('\n'),
        { mode: 0o755 },
      );
      return;
    }
    expect(args).toEqual([...install, `@zerospin/storybook@${version}`]);
    throw conflict;
  }

  expect(() => verifyAlphaConsumers(packages, version, npm)).toThrow(conflict);
  expect(new Set(directories).size).toBe(2);
  for (const cwd of directories) expect(existsSync(cwd)).toBe(false);
});
