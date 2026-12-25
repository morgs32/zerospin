import { execFileSync } from 'node:child_process';
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';

import { verifyAlphaConsumers } from './alpha-consumers.mjs';
import {
  publishedGroup,
  registryState,
  tarballIntegrity,
  waitForTarballs,
} from './alpha-registry.mjs';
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
  return tarballIntegrity(readFileSync(tarballPath(name)));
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
  if (changes) {
    throw new Error(
      `Pack from a clean checkout of the tested commit.\n${changes}`,
    );
  }
  mkdirSync(artifacts, { recursive: true });
  if (readdirSync(artifacts).length) {
    throw new Error(`Pack requires an empty artifact directory: ${artifacts}`);
  }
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
    if (integrity(name) !== packages.get(name)) {
      throw new Error(`Artifact integrity mismatch for ${name}@${version}.`);
    }
  }
  return release.packages;
}

// npm checks the current project's devEngines even for an explicit tarball.
// Keep publication and consumer verification outside the workspace.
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
  const members = await Promise.all(
    packages.map(pkg => registryState(registry, version, pkg)),
  );
  for (const [index, { name, dist }] of members.entries()) {
    if (dist) {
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
      if (!(await registryState(registry, version, packages[index])).dist) {
        throw error;
      }
      console.log(`Confirmed ${name}@${version} after npm publish failed`);
    }
  }
}

async function verify(packages) {
  await waitForTarballs(registry, version, packages);
  console.log(
    `Verified all ${packages.length} tarball downloads for ${version}.`,
  );
  verifyAlphaConsumers(packages, version, npm);
  console.log(
    `Verified SDK import, CLI startup and all ${packages.length} packages together for ${version} from ${registry.href}`,
  );
}

// The workflow holds the shared alpha promotion lock from this first registry read
// through readback. A partial promotion on even one package fences older retries.
async function promote(packages) {
  const members = await publishedGroup(registry, version, packages);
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
    if (tags.alpha !== version) {
      npm(['dist-tag', 'add', `${name}@${version}`, 'alpha']);
    }
  }
  const confirmed = await publishedGroup(registry, version, packages, true);
  for (const { name } of confirmed) {
    console.log(`${name}@alpha = ${version}`);
  }
}

if (operation === 'pack') {
  pack();
} else {
  const packages = readArtifacts();
  if (operation === 'stage') await stage(packages);
  if (operation === 'verify') await verify(packages);
  if (operation === 'promote') await promote(packages);
}
