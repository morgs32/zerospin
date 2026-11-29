import { SYSTEM_WORKER_STORAGE_LAYOUT } from '@zerospin/core/system/ownerReleaseDeployment';

/** Load the serving SystemSpec before dispatching to the framework Worker. */
export function makeSystemWorkerEntrypoint(frameworkMain: string) {
  const entrypoint = JSON.stringify(frameworkMain);
  return [
    'import systemSpec from "./system-spec.txt";',
    `import { configureServingSystemSpec, SYSTEM_WORKER_STORAGE_LAYOUT } from ${entrypoint};`,
    `if (SYSTEM_WORKER_STORAGE_LAYOUT !== ${JSON.stringify(SYSTEM_WORKER_STORAGE_LAYOUT)}) throw new Error("SystemWorker storage layout differs from the CLI");`,
    'configureServingSystemSpec(systemSpec);',
    `export { default, AgentProjectionDelivery, AggregateChain, ServiceChain, SystemRepo } from ${entrypoint};`,
    '',
  ].join('\n');
}
