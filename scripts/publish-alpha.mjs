import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import {
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join, relative, resolve, sep } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';

import {
  compareAlphaVersions,
  readReleaseGroup,
  visitInstallationDependencies,
} from './validate-release.mjs';

const [operation, directory, registryUrl, ...extra] = process.argv.slice(2);
if (
  !['pack', 'stage', 'verify', 'promote'].includes(operation) ||
  !directory ||
  (operation === 'pack' ? registryUrl : !registryUrl) ||
  extra.length
) {
  throw new Error(
    'Usage: node scripts/publish-alpha.mjs pack <directory> | {stage,verify,promote} <directory> <registry-url>',
  );
}

const artifacts = resolve(directory);
const manifestPath = join(artifacts, 'release.json');
const registry = registryUrl && new URL(registryUrl.replace(/\/?$/, '/'));
const commit = execFileSync('git', ['rev-parse', 'HEAD'], {
  encoding: 'utf8',
}).trim();
const group = readReleaseGroup();
const version = group.version;

function tarballPath(name) {
  return join(
    artifacts,
    `${name.replace(/^@/, '').replace('/', '-')}-${version}.tgz`,
  );
}

function integrity(name) {
  const digest = createHash('sha512')
    .update(readFileSync(tarballPath(name)))
    .digest('base64');
  return `sha512-${digest}`;
}

function validatePackedManifest(name) {
  const manifest = JSON.parse(
    execFileSync('tar', ['-xOzf', tarballPath(name), 'package/package.json'], {
      encoding: 'utf8',
    }),
  );
  if (
    manifest.name !== name ||
    manifest.version !== version ||
    manifest.private
  ) {
    throw new Error(`Unexpected packed manifest for ${name}@${version}.`);
  }
  visitInstallationDependencies(
    manifest,
    ({ field, key, spec, name: dependency, version: requested }) => {
      if (
        /^(workspace:|file:|link:)/.test(spec) ||
        (group.packages.some(member => member.name === dependency) &&
          requested !== version)
      ) {
        throw new Error(
          `${name} packs ${field}.${key} as ${spec}; expected a published dependency at the fixed version.`,
        );
      }
    },
  );
}

function pack() {
  const changes = execFileSync('git', ['status', '--porcelain'], {
    encoding: 'utf8',
  });
  if (changes)
    throw new Error(
      `Pack from a clean checkout of the tested commit.\n${changes}`,
    );
  mkdirSync(artifacts, { recursive: true });
  if (readdirSync(artifacts).length)
    throw new Error(`Pack requires an empty artifact directory: ${artifacts}`);
  const packages = group.packages.map(({ name, path }) => {
    execFileSync('pnpm', ['pack', '--out', tarballPath(name)], {
      cwd: path,
      stdio: ['ignore', 'ignore', 'inherit'],
    });
    validatePackedManifest(name);
    const digest = integrity(name);
    console.log(`Packed ${name}@${version} ${digest}`);
    return { name, integrity: digest };
  });
  writeFileSync(
    manifestPath,
    JSON.stringify({ commit, version, packages }, null, 2) + '\n',
  );
}

function readArtifacts() {
  const release = JSON.parse(readFileSync(manifestPath, 'utf8'));
  if (
    release.commit !== commit ||
    release.version !== version ||
    release.packages.length !== group.packages.length
  ) {
    throw new Error(
      `The release artifact must match all packages at ${commit} (${version}).`,
    );
  }
  const packages = new Map(
    release.packages.map(pkg => [pkg.name, pkg.integrity]),
  );
  for (const { name } of group.packages) {
    if (integrity(name) !== packages.get(name))
      throw new Error(`Artifact integrity mismatch for ${name}@${version}.`);
  }
  return release.packages;
}

async function registryState({ name, integrity: expected }) {
  const url = new URL(name.replace('/', '%2f'), registry);
  const response = await fetch(url, {
    headers: { Accept: 'application/json', 'Cache-Control': 'no-cache' },
    signal: AbortSignal.timeout(30_000),
  });
  if (response.status === 404) return { name, exists: false, tags: {} };
  if (!response.ok)
    throw new Error(`Cannot read ${url}: HTTP ${response.status}.`);
  const metadata = await response.json();
  const published = metadata.versions[version];
  if (published && published.dist?.integrity !== expected) {
    throw new Error(
      `Registry integrity mismatch for ${name}@${version}. Prepare a fresh group version.`,
    );
  }
  return { name, exists: Boolean(published), tags: metadata['dist-tags'] };
}

// npm checks the current project's devEngines even for an explicit tarball.
// Keep publication outside the Bun workspace and verification in its empty project.
function npm(args, cwd = artifacts) {
  execFileSync(
    'npm',
    [
      ...args,
      `--registry=${registry.href}`,
      `--@zerospin:registry=${registry.href}`,
    ],
    {
      cwd,
      stdio: 'inherit',
    },
  );
}

async function stage(packages) {
  const members = await Promise.all(packages.map(registryState));
  for (const [index, { name, exists }] of members.entries()) {
    if (exists) {
      console.log(`Verified existing ${name}@${version}`);
      continue;
    }
    try {
      npm([
        'publish',
        tarballPath(name),
        '--access=public',
        '--tag=alpha-pending',
        '--ignore-scripts',
        '--loglevel=warn',
      ]);
    } catch (error) {
      // A concurrent retry or lost response can leave the intended bytes published.
      if (!(await registryState(packages[index])).exists) throw error;
      console.log(`Confirmed ${name}@${version} after npm publish failed`);
    }
  }
}

// Allow 15 minutes of propagation waits after publication or tag updates.
async function publishedGroup(packages, confirmAlpha = false) {
  for (let attempt = 0; ; attempt++) {
    const members = await Promise.all(packages.map(registryState));
    const pending = members.filter(
      member =>
        !member.exists || (confirmAlpha && member.tags.alpha !== version),
    );
    if (!pending.length) return members;
    const details = pending
      .map(({ name, exists, tags }) =>
        exists
          ? name + '@alpha resolves to ' + (tags.alpha ?? 'no version')
          : name + '@' + version + ' is missing',
      )
      .join(', ');
    if (attempt === 30) {
      throw new Error(
        'Registry readback timed out for ' + version + ': ' + details,
      );
    }
    console.log('Waiting for npm propagation: ' + details);
    await delay(30_000);
  }
}

async function verify(packages) {
  await publishedGroup(packages);
  const temp = relative(process.cwd(), realpathSync(tmpdir()));
  if (temp !== '..' && !temp.startsWith(`..${sep}`)) {
    throw new Error(
      'Set TMPDIR outside the workspace for clean consumer verification.',
    );
  }
  const cwd = mkdtempSync(join(tmpdir(), 'zerospin-alpha-'));
  try {
    writeFileSync(join(cwd, 'package.json'), JSON.stringify({ private: true }));
    npm(
      [
        'install',
        '--no-audit',
        '--no-fund',
        '--prefer-online',
        `@zerospin/sdk@${version}`,
        `@zerospin/cli@${version}`,
      ],
      cwd,
    );
    execFileSync(
      process.execPath,
      [
        '--input-type=module',
        '-e',
        "import { makeSystem } from '@zerospin/sdk'; import assert from 'node:assert/strict'; assert.equal(typeof makeSystem, 'function');",
      ],
      { cwd, stdio: 'inherit' },
    );
    execFileSync(join(cwd, 'node_modules', '.bin', 'zerospin'), ['--help'], {
      cwd,
      stdio: 'inherit',
    });
    console.log(
      `Verified SDK import and CLI startup for ${version} from ${registry.href}`,
    );
  } finally {
    rmSync(cwd, { recursive: true, force: true });
  }
}

// The workflow holds the shared alpha promotion lock from this first registry read
// through readback. A partial promotion on even one package fences older retries.
async function promote(packages) {
  const members = await publishedGroup(packages);
  const newer = members.find(
    ({ tags }) => tags.alpha && compareAlphaVersions(tags.alpha, version) > 0,
  );
  if (newer) {
    console.log(
      `Skipping ${version}: ${newer.name}@alpha already resolves to ${newer.tags.alpha}.`,
    );
    return;
  }
  for (const { name, tags } of members) {
    if (tags.alpha !== version)
      npm(['dist-tag', 'add', `${name}@${version}`, 'alpha']);
  }
  const confirmed = await publishedGroup(packages, true);
  for (const { name } of confirmed) {
    console.log(`${name}@alpha = ${version}`);
  }
}

if (operation === 'pack') pack();
else {
  const packages = readArtifacts();
  if (operation === 'stage') await stage(packages);
  if (operation === 'verify') await verify(packages);
  if (operation === 'promote') await promote(packages);
}
