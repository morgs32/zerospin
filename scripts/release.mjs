import { execFileSync } from 'node:child_process';

import { isAlphaVersion } from './validate-release.mjs';

const [version] = process.argv.slice(2);
if (process.argv.length !== 3 || !isAlphaVersion(version)) {
  throw new Error('Usage: pnpm release <X.Y.Z-alpha.N>');
}

// Check the maintainer's Towncrier installation before changing manifests.
const options = { stdio: 'inherit' };
execFileSync('towncrier', ['--version'], options);
execFileSync(
  'pnpm',
  ['nx', 'release', 'version', version, '--groups', 'zerospin'],
  options,
);
execFileSync('towncrier', ['build', '--version', version, '--yes'], options);
