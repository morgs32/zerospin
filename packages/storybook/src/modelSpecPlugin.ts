import { dirname, isAbsolute } from 'node:path';

import { makeSystemSpec } from '@zerospin/core/system/make/makeSystemSpec';
import { ZerospinConfigSchema } from '@zerospin/core/system/ZerospinConfigSchema';
import * as Schema from 'effect/Schema';
import { mapValues } from 'es-toolkit';
import {
  normalizePath,
  runnerImport,
  type Plugin,
  type ViteDevServer,
} from 'vite';

import type { IModelDiagramData, IModelDiagramState } from './modelData.js';

const moduleId = 'virtual:zerospin-storybook-models';
const resolvedId = '\0' + moduleId;

/** Run the authored System in a fresh Node module graph on every evaluation. */
async function readModelData(
  configFile: string,
  watch: (file: string) => void,
): Promise<IModelDiagramData> {
  const { module } = await runnerImport<{ default?: unknown }>(configFile, {
    root: dirname(configFile),
    resolve: { tsconfigPaths: true },
    plugins: [
      {
        name: 'zerospin-model-dependencies',
        enforce: 'pre',
        configEnvironment(_name, environment) {
          // Transform linked authored packages on each read while sharing Zerospin release constructors.
          if (environment.resolve?.external === true) {
            environment.resolve.external = ['@zerospin/sdk', '@zerospin/core'];
          }
        },
        load(file) {
          // Observe files before evaluation, including the file that fails to load.
          if (isAbsolute(file)) watch(normalizePath(file));
        },
      },
    ],
  });
  if (!Schema.is(ZerospinConfigSchema)(module.default)) {
    throw new Error(
      `Invalid Zerospin config at ${configFile}. Export the result of makeConfig({ system }).`,
    );
  }
  const spec = makeSystemSpec({ system: module.default.system });
  return {
    aggregates: mapValues(spec.aggregates, owner => owner.modelVersions),
    services: mapValues(spec.services, owner => owner.modelVersions),
  };
}

export function modelSpecPlugin(configFile: string): Plugin {
  let server: ViteDevServer | undefined;
  let dependencies = new Set<string>();
  let state: IModelDiagramState = { data: null, error: null };
  return {
    name: 'zerospin-storybook-models',
    configureServer(devServer) {
      server = devServer;
      server.watcher.add(configFile);
    },
    resolveId(id) {
      return id === moduleId ? resolvedId : null;
    },
    async load(id) {
      if (id !== resolvedId) return;
      const files = new Set([normalizePath(configFile)]);
      try {
        const data = await readModelData(configFile, file => {
          files.add(file);
          server?.watcher.add(file);
        });
        state = { data, error: null };
        dependencies = files;
      } catch (error) {
        if (!server) throw error;
        // A new import might not exist yet. Watch its importing directory for creation.
        for (const file of files) {
          dependencies.add(file);
          server.watcher.add(dirname(file));
        }
        state = {
          data: state.data,
          error: error instanceof Error ? error.message : String(error),
        };
      }
      return `export default ${JSON.stringify(state)};`;
    },
    hotUpdate({ file, modules, type }) {
      if (
        !dependencies.has(normalizePath(file)) &&
        !(state.error && type === 'create')
      ) {
        return;
      }
      const diagram = this.environment.moduleGraph.getModuleById(resolvedId);
      return diagram && !modules.includes(diagram)
        ? [...modules, diagram]
        : modules;
    },
  };
}
