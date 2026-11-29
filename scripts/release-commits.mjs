import { execFileSync } from 'node:child_process';

const [base, head] = process.argv.slice(2);
function git(...args) {
  return execFileSync('git', args, { encoding: 'utf8' }).trim();
}

// A push can contain several releases followed by an ordinary change. Test the
// main-line commit which introduced each version, including the merge for a PR.
const sdk = 'packages/sdk/package.json';
const commits = git(
  'rev-list',
  '--first-parent',
  '--reverse',
  `${base}..${head}`,
  '--',
  sdk,
);
const versionAt = commit => JSON.parse(git('show', `${commit}:${sdk}`)).version;
const releases = commits
  .split('\n')
  .filter(commit => commit && versionAt(commit) !== versionAt(`${commit}^1`));
console.log(`commits=${JSON.stringify([...new Set([...releases, head])])}`);
