import { execFileSync } from 'node:child_process';
import { mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, relative, sep } from 'node:path';

export function verifyAlphaConsumers(packages, version, npm) {
  const temp = relative(process.cwd(), realpathSync(tmpdir()));
  if (temp !== '..' && !temp.startsWith(`..${sep}`)) {
    throw new Error(
      'Set TMPDIR outside the workspace for clean consumer verification.',
    );
  }
  // Other group members could mask a missing dependency in the SDK or CLI.
  installInCleanProject(['@zerospin/sdk', '@zerospin/cli'], verifySdkAndCli);
  installInCleanProject(packages.map(({ name }) => name));

  function installInCleanProject(names, afterInstall) {
    const cwd = mkdtempSync(join(tmpdir(), 'zerospin-alpha-'));
    try {
      writeFileSync(
        join(cwd, 'package.json'),
        JSON.stringify({ private: true }),
      );
      npm(
        [
          'install',
          '--no-audit',
          '--no-fund',
          '--prefer-online',
          ...names.map(name => `${name}@${version}`),
        ],
        cwd,
      );
      afterInstall?.(cwd);
    } finally {
      rmSync(cwd, { recursive: true, force: true });
    }
  }
}

function verifySdkAndCli(cwd) {
  execFileSync(
    process.execPath,
    [
      '--input-type=module',
      '-e',
      "import { makeSystem } from '@zerospin/sdk/server'; import assert from 'node:assert/strict'; assert.equal(typeof makeSystem, 'function');",
    ],
    { cwd, stdio: 'inherit' },
  );
  execFileSync(join(cwd, 'node_modules', '.bin', 'zerospin'), ['--help'], {
    cwd,
    stdio: 'inherit',
  });
}
