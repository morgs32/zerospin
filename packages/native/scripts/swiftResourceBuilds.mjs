import { existsSync, readFileSync } from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';

import { Glob, JSONC, YAML } from 'bun';

function workspacePackages(root) {
  const { packages } = YAML.parse(
    readFileSync(join(root, 'pnpm-workspace.yaml'), 'utf8'),
  );
  const excluded = packages
    .filter(pattern => pattern.startsWith('!'))
    .map(pattern => new Glob(pattern.slice(1)));
  const byName = new Map();
  for (const pattern of packages) {
    if (pattern.startsWith('!')) continue;
    const manifests = new Glob(`${pattern}/package.json`);
    for (const path of manifests.scanSync({ cwd: root })) {
      const directory = dirname(path);
      if (excluded.some(glob => glob.match(directory))) continue;
      // resolve.exports checks conditions in declaration order. Explicit source
      // entries must win even when a package puts import or default first.
      const manifest = JSON.parse(
        readFileSync(join(root, path), 'utf8'),
        (_, value) =>
          typeof value?.source === 'string'
            ? { source: value.source, ...value }
            : value,
      );
      byName.set(manifest.name, { directory, manifest });
    }
  }
  return byName;
}

function typescriptDirectories(directory) {
  for (const file of ['tsconfig.lib.json', 'tsconfig.json']) {
    const config = join(directory, file);
    if (!existsSync(config)) continue;
    const { rootDir, outDir } =
      JSONC.parse(readFileSync(config, 'utf8')).compilerOptions ?? {};
    if (!rootDir || !outDir) continue;
    return {
      source: resolve(directory, rootDir),
      output: resolve(directory, outDir),
    };
  }
}

function sourcePath(directory, entry, mapping) {
  const path = resolve(directory, entry);
  if (mapping && path.startsWith(mapping.output + '/')) {
    return resolve(mapping.source, relative(mapping.output, path));
  }
  if (
    !path.startsWith(directory + '/') ||
    path.startsWith(join(directory, 'dist') + '/')
  ) {
    throw new Error(`Unsupported workspace source path ${entry}`);
  }
  return path;
}

export function declaredDependency(manifest, name) {
  for (const section of [
    'dependencies',
    'optionalDependencies',
    'devDependencies',
    'peerDependencies',
  ]) {
    const declared = manifest[section]?.[name];
    if (declared) {
      // pnpm records an auto-installed peer under dependencies.
      return {
        name,
        declared,
        section: section === 'peerDependencies' ? 'dependencies' : section,
      };
    }
  }
  throw new Error(`Undeclared dependency ${name}`);
}

function importedPackage(props) {
  const { owner, specifier, packages, onDependency } = props;
  const name = specifier
    .split('/')
    .slice(0, specifier.startsWith('@') ? 2 : 1)
    .join('/');
  if (name === owner.manifest.name) return owner;
  const dependency = declaredDependency(owner.manifest, name);
  let workspace;
  if (dependency.declared.startsWith('workspace:')) {
    workspace = packages.get(name);
    if (!workspace) throw new Error(`Missing workspace package ${name}`);
  }
  onDependency?.({ ...owner, ...dependency, workspace });
  return workspace;
}

// esbuild reads sideEffects at the source path. A package may instead
// list the compiled path used by its public export.
function publishedSideEffects(props) {
  const { manifest, directory, mapping, source, entry } = props;
  if (!Array.isArray(manifest.sideEffects)) return false;
  const paths = [entry.replace(/^\.\//, '')];
  if (mapping && source.startsWith(mapping.source + '/')) {
    const output = relative(mapping.source, source).replace(
      /\.(m|c)?tsx?$/,
      '.$1js',
    );
    paths.push(relative(directory, resolve(mapping.output, output)));
  }
  return manifest.sideEffects.some(pattern => {
    const glob = pattern.includes('/')
      ? pattern.replace(/^\.\//, '')
      : '**/' + pattern;
    return paths.some(path => new Glob(glob).match(path));
  });
}

function resolveWorkspaceSource(props) {
  const { root, resolveExport, onDependency } = props;
  const packages = workspacePackages(root);
  const owners = [...packages.values()].sort(
    (left, right) => right.directory.length - left.directory.length,
  );
  return {
    name: 'workspace-source',
    setup(build) {
      build.onResolve({ filter: /^[^/]/ }, async args => {
        const { importer, path: specifier, kind, resolveDir } = args;
        if (!importer || importer.includes('/node_modules/')) return;
        const file = relative(root, importer);
        const owner = owners.find(workspace =>
          file.startsWith(workspace.directory + '/'),
        );
        if (!owner) {
          throw new Error(`No workspace package for ${specifier} in ${file}`);
        }
        const { manifest } = owner;
        const local = specifier.startsWith('.');
        if (local && !Array.isArray(manifest.sideEffects)) return;

        const options = {
          browser: true,
          require: kind.startsWith('require'),
          conditions: ['source', 'module'],
        };
        try {
          const dependency = specifier.startsWith('#')
            ? resolveExport(manifest, specifier, options)?.[0]
            : specifier;
          if (!dependency) throw new Error('Missing package import');

          let workspace = owner;
          let entry = dependency;
          if (!dependency.startsWith('.')) {
            workspace = importedPackage({
              owner,
              specifier: dependency,
              packages,
              onDependency,
            });
            if (!workspace) {
              if (onDependency) return { path: dependency, external: true };
              if (dependency !== specifier) {
                return build.resolve(dependency, { kind, resolveDir });
              }
              return;
            }
            // Keep pkg/#name in exports. Only #name inside its owner uses imports.
            const subpath =
              '.' + dependency.slice(workspace.manifest.name.length);
            entry = resolveExport(workspace.manifest, subpath, options)?.[0];
            if (!entry) {
              throw new Error(`Missing exports in ${workspace.manifest.name}`);
            }
          }
          const packageDir = resolve(root, workspace.directory);
          const mapping = typescriptDirectories(packageDir);
          const path = local
            ? resolve(resolveDir, entry)
            : sourcePath(packageDir, entry, mapping);
          const result = await build.resolve(path, { kind, resolveDir });
          if (result.errors.length) {
            throw new Error(`Cannot resolve workspace source ${path}`);
          }
          if (
            publishedSideEffects({
              manifest: workspace.manifest,
              directory: packageDir,
              mapping,
              source: result.path,
              entry,
            })
          ) {
            result.sideEffects = true;
          }
          return result;
        } catch (error) {
          throw new Error(
            `${manifest.name} imports ${specifier}: ${error.message}`,
          );
        }
      });
    },
  };
}

export function swiftResourceBuilds(props) {
  const { root } = props;
  const common = {
    absWorkingDir: resolve(root, 'packages/native'),
    bundle: true,
    format: 'iife',
    platform: 'browser',
    target: 'es2022',
    plugins: [resolveWorkspaceSource(props)],
    logLevel: 'info',
  };
  return {
    host: {
      ...common,
      entryPoints: ['src/host.js'],
      outfile: '../swift/Sources/Zerospin/Resources/host.bundle.js',
    },
    game: {
      ...common,
      entryPoints: ['../../examples/tic-tac-toe/src/nativeGameSession.ts'],
      outfile: 'dist/tic-tac-toe.js',
      globalName: 'ZerospinApp',
    },
  };
}
