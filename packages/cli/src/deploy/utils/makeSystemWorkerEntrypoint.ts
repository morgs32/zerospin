import { SYSTEM_WORKER_STORAGE_LAYOUT } from '@zerospin/core/system/ownerReleaseDeployment';

/** Load the serving SystemSpec before dispatching to the framework Worker. */
export function makeSystemWorkerEntrypoint(
  frameworkMain: string,
  packaged = false,
) {
  const entrypoint = JSON.stringify(frameworkMain);
  return [
    'import systemSpec from "./system-spec.txt";',
    ...(packaged
      ? [
          `import InstanceWorker from ${entrypoint};`,
          'const { configureServingSystemSpec, storageLayout: SYSTEM_WORKER_STORAGE_LAYOUT } = InstanceWorker;',
        ]
      : [
          `import { configureServingSystemSpec, SYSTEM_WORKER_STORAGE_LAYOUT } from ${entrypoint};`,
        ]),
    `if (SYSTEM_WORKER_STORAGE_LAYOUT !== ${JSON.stringify(SYSTEM_WORKER_STORAGE_LAYOUT)}) throw new Error("SystemWorker storage requires ${SYSTEM_WORKER_STORAGE_LAYOUT}. The framework entrypoint reported " + (SYSTEM_WORKER_STORAGE_LAYOUT ?? "no layout marker") + ".");`,
    'configureServingSystemSpec(systemSpec);',
    `export { default, InstanceRouter, AggregateChain, ServiceChain, SystemRepo, AggregateActorChain, AggregateActorCommandArchive, AggregateActorExposedArchive, ServiceActorChain, ServiceActorCommandArchive, ServiceActorExposedArchive } from ${entrypoint};`,
    '',
  ].join('\n');
}
