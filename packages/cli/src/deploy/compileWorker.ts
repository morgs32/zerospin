import ts from 'typescript';
import { build } from 'vite-plus';

import { agentReleaseInitializers } from './agentReleaseInitializers.js';
import type { IReleaseSource } from './loadReleaseSources.js';

interface IWorkerBuild {
  projectDirectory: string;
  entrypoint: string;
  workerName: string;
  agentSources?: readonly IReleaseSource[];
}

const runtimeImport = /^(?:cloudflare|node):/;

export async function compileWorker({
  projectDirectory,
  entrypoint,
  workerName,
  agentSources = [],
}: IWorkerBuild): Promise<string> {
  const result = await build({
    root: projectDirectory,
    configFile: false,
    envDir: false,
    publicDir: false,
    plugins: [agentReleaseInitializers(agentSources)],
    resolve: {
      tsconfigPaths: true,
      conditions: ['workerd', 'worker', 'module'],
    },
    build: {
      write: false,
      target: 'esnext',
      minify: true,
      modulePreload: false,
      rolldownOptions: {
        input: entrypoint,
        preserveEntrySignatures: 'strict',
        external: id => runtimeImport.test(id),
        output: {
          format: 'es',
          codeSplitting: false,
          comments: { legal: true },
        },
      },
    },
  }).catch(cause => {
    throw new Error(`Could not compile ${workerName}: ${String(cause)}`, {
      cause,
    });
  });

  const outputs = (Array.isArray(result) ? result : [result]).flatMap(output =>
    'output' in output ? output.output : [],
  );
  const [module] = outputs;
  if (outputs.length !== 1 || module?.type !== 'chunk') {
    throw new Error(`Expected one JavaScript module for ${workerName}.`);
  }
  for (const id of [...module.imports, ...module.dynamicImports]) {
    if (!runtimeImport.test(id)) {
      throw new Error(`Worker ${workerName} requires unresolved import ${id}.`);
    }
  }
  const source = ts.createSourceFile(
    'worker.mjs',
    module.code,
    ts.ScriptTarget.Latest,
    false,
    ts.ScriptKind.JS,
  );
  function checkDynamicImport(node: ts.Node): void {
    if (
      ts.isCallExpression(node) &&
      node.expression.kind === ts.SyntaxKind.ImportKeyword
    ) {
      const [specifier] = node.arguments;
      if (
        !specifier ||
        !ts.isStringLiteralLike(specifier) ||
        !runtimeImport.test(specifier.text)
      ) {
        throw new Error(
          `Worker ${workerName} requires unresolved import ${node.getText(source)}.`,
        );
      }
    }
    ts.forEachChild(node, checkDynamicImport);
  }
  checkDynamicImport(source);
  return module.code;
}
