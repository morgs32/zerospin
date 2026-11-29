import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { join, relative, resolve } from 'node:path';

import { mapValues } from 'es-toolkit';

const sdk = '@zerospin/sdk';
const cli = '@zerospin/cli';
const alpha = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)-alpha\.(0|[1-9]\d*)$/;

export function isAlphaVersion(version) {
  if (typeof version !== 'string' || version.length > 256) return false;
  const components = alpha.exec(version);
  return (
    components !== null &&
    components[0] === version &&
    components.slice(1, 4).every(value => Number.isSafeInteger(Number(value)))
  );
}

export function compareAlphaVersions(left, right) {
  if (!isAlphaVersion(left) || !isAlphaVersion(right)) {
    throw new Error(`Cannot compare alpha versions ${left} and ${right}`);
  }
  const leftParts = left.match(/\d+/g).map(BigInt);
  const rightParts = right.match(/\d+/g).map(BigInt);
  for (const [index, part] of leftParts.entries()) {
    if (part !== rightParts[index]) return part > rightParts[index] ? 1 : -1;
  }
  return 0;
}

function readJson(path) {
  return JSON.parse(readFileSync(path, 'utf8'));
}

export function visitInstallationDependencies(manifest, visit) {
  for (const field of [
    'dependencies',
    'optionalDependencies',
    'peerDependencies',
  ]) {
    mapValues(manifest[field] ?? {}, (spec, key) => {
      const alias =
        /^npm:((?:@[^/]+\/)?[^@/]+)(?:@(.*))?$/.exec(spec) ??
        /^workspace:((?:@[^/]+\/)?[^@/]+)@(.*)$/.exec(spec);
      visit({
        field,
        key,
        spec,
        name: alias?.[1] ?? key,
        version: alias ? alias[2] : spec,
      });
    });
  }
}

export function readReleaseGroup() {
  const group = readJson('nx.json').release.groups.zerospin;
  if (
    group.projectsRelationship !== 'fixed' ||
    !Array.isArray(group.projects)
  ) {
    throw new Error('nx.json must explicitly list the fixed zerospin group');
  }
  const members = new Set(group.projects);
  if (members.size !== group.projects.length) {
    throw new Error('Duplicate member in the zerospin release group');
  }
  const projects = JSON.parse(
    execFileSync('pnpm', ['-r', 'list', '--depth', '-1', '--json'], {
      encoding: 'utf8',
    }),
  );
  const workspace = new Map(projects.map(project => [project.name, project]));
  const namesByPath = new Map(
    projects.map(project => [project.path, project.name]),
  );

  function readMember(path) {
    const name = path.at(-1);
    const project = workspace.get(name);
    const chain = path.join(' -> ');
    if (!project) throw new Error(`${chain}: missing workspace package`);
    const manifest = readJson(join(project.path, 'package.json'));
    if (manifest.private || manifest.publishConfig?.access === 'restricted') {
      throw new Error(`${chain}: cannot be published as a public npm package`);
    }
    if (!members.has(name))
      throw new Error(`${chain}: missing from the zerospin group`);
    return manifest;
  }

  const paths = [[sdk], [cli]];
  const visited = new Set();
  for (const path of paths) {
    const name = path.at(-1);
    if (visited.has(name)) continue;
    visited.add(name);
    const manifest = readMember(path);
    visitInstallationDependencies(
      manifest,
      ({ key, name: dependency, spec }) => {
        const directory = workspace.get(name).path;
        if (/^(file:|link:)/.test(spec)) {
          const localPath = resolve(
            directory,
            spec.slice(spec.indexOf(':') + 1),
          );
          const localName = namesByPath.get(localPath) ?? key;
          throw new Error(
            `${[...path, localName].join(' -> ')}: local dependency ${key}=${spec} cannot be installed from npm`,
          );
        }
        if (spec.startsWith('workspace:.')) {
          const localPath = resolve(directory, spec.slice('workspace:'.length));
          paths.push([...path, namesByPath.get(localPath) ?? spec]);
        } else if (workspace.has(dependency) || spec.startsWith('workspace:')) {
          paths.push([...path, dependency]);
        }
      },
    );
  }

  const version = workspace.get(sdk).version;
  if (!isAlphaVersion(version)) {
    throw new Error(
      `${sdk}: expected an exact X.Y.Z-alpha.N version, found ${version}`,
    );
  }
  const packages = group.projects.map(name => {
    if (!visited.has(name)) readMember([name]);
    const project = workspace.get(name);
    if (project.version !== version) {
      throw new Error(
        `${name}@${project.version}: fixed group must match ${sdk}@${version}`,
      );
    }
    return { name, path: project.path };
  });
  return { version, packages };
}

if (import.meta.main) {
  const [base, ...extra] = process.argv.slice(2);
  if (!base || extra.length)
    throw new Error('Usage: node scripts/validate-release.mjs <base-sha>');
  const { packages, version } = readReleaseGroup();
  const sdkPath = packages.find(entry => entry.name === sdk).path;
  const manifestPath = relative(process.cwd(), join(sdkPath, 'package.json'));
  const baseVersion = JSON.parse(
    execFileSync('git', ['show', `${base}:${manifestPath}`], {
      encoding: 'utf8',
    }),
  ).version;
  const change = compareAlphaVersions(version, baseVersion);
  if (change < 0)
    throw new Error(
      `Group version decreased from ${baseVersion} to ${version}`,
    );
  console.error(
    `Validated ${packages.length} fixed release packages at ${version} (base ${baseVersion})`,
  );
  console.log(`version=${change > 0 ? version : ''}`);
}
