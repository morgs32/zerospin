import { execFileSync } from 'node:child_process';
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempDisposableSync,
  readFileSync,
  realpathSync,
  writeFileSync,
} from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { dirname, isAbsolute, join, relative, resolve } from 'node:path';

import { Glob, YAML } from 'bun';

import {
  declaredDependency,
  swiftResourceBuilds,
} from './swiftResourceBuilds.mjs';

const root = resolve(import.meta.dirname, '../../..');
const native = 'packages/native';
const lock = YAML.parse(readFileSync(join(root, 'pnpm-lock.yaml'), 'utf8'));
const workspace = YAML.parse(
  readFileSync(join(root, 'pnpm-workspace.yaml'), 'utf8'),
);
// esbuild canonicalizes symlinks in importer paths, including /var on macOS.
using scratch = mkdtempDisposableSync(
  join(realpathSync(tmpdir()), 'swift-resources-'),
);
const importers = { '.': {} };
const manifests = new Map();

function includeDependency(props) {
  const { directory, manifest, name, section, declared, workspace } = props;
  const resolution = lock.importers[directory]?.[section]?.[name];
  const version = resolution?.version;
  if (!version || resolution.specifier !== declared) {
    throw new Error(`No matching frozen resolution for ${name}`);
  }
  if (workspace) {
    if (version !== 'link:' + relative(directory, workspace.directory)) {
      throw new Error(`Invalid workspace link for ${name}`);
    }
    return;
  }
  const snapshot = declared.startsWith('npm:') ? version : `${name}@${version}`;
  if (!lock.snapshots[snapshot] || !lock.packages[snapshot.split('(')[0]]) {
    throw new Error(`Missing locked package for ${name}`);
  }

  if (!manifests.has(directory)) {
    manifests.set(directory, { name: manifest.name });
  }
  const projected = manifests.get(directory);
  (projected[section] ??= {})[name] = declared;
  const importer = (importers[directory] ??= {});
  (importer[section] ??= {})[name] = resolution;
}

function scratchPath(path) {
  if (
    isAbsolute(path) ||
    path.split('/').some(part => ['..', 'node_modules', 'dist'].includes(part))
  ) {
    throw new Error(`Unsupported workspace input ${path}`);
  }
  return join(scratch.path, path);
}

function copyInput(path) {
  const destination = scratchPath(path);
  mkdirSync(dirname(destination), { recursive: true });
  copyFileSync(join(root, path), destination);
}

function install() {
  for (const [directory, manifest] of manifests) {
    const project = scratchPath(directory);
    mkdirSync(project, { recursive: true });
    writeFileSync(join(project, 'package.json'), JSON.stringify(manifest));
  }
  // Only the importers change. pnpm follows the original snapshots including
  // peer bindings, integrity data and patches in both frozen installs.
  writeFileSync(
    join(scratch.path, 'pnpm-lock.yaml'),
    YAML.stringify({ ...lock, importers }, null, 2),
  );
  execFileSync('pnpm', ['install', '--frozen-lockfile'], {
    cwd: scratch.path,
    stdio: 'inherit',
  });
}

async function discoverSources(build, resolveExport) {
  const scan = swiftResourceBuilds({
    root,
    resolveExport,
    onDependency: includeDependency,
  });
  const sources = new Set();
  for (const options of Object.values(scan)) {
    const { metafile } = await build({
      ...options,
      write: false,
      metafile: true,
      logLevel: 'silent',
    });
    for (const input of Object.keys(metafile.inputs)) {
      sources.add(relative(root, resolve(options.absWorkingDir, input)));
    }
  }
  return sources;
}

// Keep the relative source paths that esbuild prints in bundles. Restore the
// authored manifests for exports and tree shaking only after pnpm is finished.
function copySources(sources) {
  const directories = new Set();
  for (const source of sources) {
    copyInput(source);
    for (
      let directory = dirname(source);
      !directories.has(directory);
      directory = dirname(directory)
    ) {
      directories.add(directory);
      const manifest = join(directory, 'package.json');
      if (existsSync(join(root, manifest))) copyInput(manifest);
      for (const config of new Glob('tsconfig*.json').scanSync({
        cwd: join(root, directory),
      })) {
        copyInput(join(directory, config));
      }
    }
  }
}

copyInput('pnpm-workspace.yaml');
for (const patch of Object.values(workspace.patchedDependencies ?? {})) {
  copyInput(patch);
}
const { packageManager } = JSON.parse(
  readFileSync(join(root, 'package.json'), 'utf8'),
);
writeFileSync(
  join(scratch.path, 'package.json'),
  JSON.stringify({ private: true, packageManager }),
);
const manifest = JSON.parse(
  readFileSync(join(root, native, 'package.json'), 'utf8'),
);
for (const name of ['esbuild', 'resolve.exports']) {
  try {
    includeDependency({
      directory: native,
      manifest,
      ...declaredDependency(manifest, name),
    });
  } catch (error) {
    throw new Error(`${manifest.name} imports ${name}: ${error.message}`);
  }
}
install();

const fromNative = createRequire(join(scratch.path, native, 'package.json'));
const { build } = fromNative('esbuild');
const { resolve: resolveExport } = fromNative('resolve.exports');
const sources = await discoverSources(build, resolveExport);
install();
copySources(sources);

const resources = swiftResourceBuilds({ root: scratch.path, resolveExport });
for (const options of Object.values(resources)) await build(options);
for (const options of Object.values(resources)) {
  const output = resolve(options.absWorkingDir, options.outfile);
  const destination = join(root, relative(scratch.path, output));
  mkdirSync(dirname(destination), { recursive: true });
  copyFileSync(output, destination);
}
