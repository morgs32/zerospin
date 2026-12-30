import { AggregateReleaseSchema } from '@zerospin/core/aggregate/AggregateReleaseSchema';
import type { IAnyAggregateRelease } from '@zerospin/core/aggregate/types';
import { finalizeContractLineage } from '@zerospin/core/contracts/make/constructContractRelease';
import { executionContracts } from '@zerospin/core/declaration/executionContracts';
import { makeReleaseSpec } from '@zerospin/core/declaration/makeReleaseSpec';
import { validateReleaseContractGrants } from '@zerospin/core/declaration/validateReleaseContractGrants';
import type { IAnyServiceRelease } from '@zerospin/core/service/types';
import { System } from '@zerospin/core/system/System';
import type {
  ISystem,
  ISystemConfig,
  ITelemetryConfig,
} from '@zerospin/core/system/types';
import { NanoIdFactory } from '@zerospin/core/utils/NanoIdFactory';
import { UlidMonotonicFactory } from '@zerospin/core/utils/UlidMonotonicFactory';
import { configureAuthoredWorker } from '@zerospin/system-worker/workerConfiguration/workerConfiguration';
import * as Context from 'effect/Context';
import * as Effect from 'effect/Effect';
import * as Layer from 'effect/Layer';
import * as ManagedRuntime from 'effect/ManagedRuntime';
import * as Schema from 'effect/Schema';
import { isEqual } from 'es-toolkit';

export type IOwnerReleaseWorkerConfig = {
  systemSpecHash: string | undefined;
  systemName: string;
  telemetry?: ITelemetryConfig;
};

export function configureOwnerReleaseRuntime(
  config: IOwnerReleaseWorkerConfig,
  release: IAnyAggregateRelease | IAnyServiceRelease,
  serviceBuilds?: ReadonlyMap<string, IAnyServiceRelease>,
) {
  const inventory = executionContracts(release);
  validateReleaseContractGrants(release, inventory);
  const contracts = new Set(Object.values(inventory));
  const system: ISystem = {
    name: config.systemName,
    ...(Schema.is(AggregateReleaseSchema)(release)
      ? {
          aggregates: {
            [release.name]: { releases: { [release.version]: release } },
          },
          services: {},
        }
      : {
          aggregates: {},
          services: {
            [release.name]: {
              releases: { [release.version]: release },
            },
          },
        }),
  };
  if (serviceBuilds !== undefined) {
    if (serviceBuilds.size === 0) {
      throw new Error('A Service Worker must contain at least one build');
    }
    const expected = makeReleaseSpec(release);
    for (const [buildId, build] of serviceBuilds) {
      if (
        !buildId ||
        Schema.is(AggregateReleaseSchema)(release) ||
        build.name !== release.name ||
        build.version !== release.version
      ) {
        throw new Error('Service build must belong to the configured release');
      }
      // An external invocation pins a Service release and carries no execution build ID.
      if (Object.keys(build.external).length !== 0) {
        throw new Error('service-build-external-operations-unsupported');
      }
      const buildInventory = executionContracts(build);
      validateReleaseContractGrants(build, buildInventory);
      if (!isEqual(makeReleaseSpec(build), expected)) {
        throw new Error(
          'Service build declarations do not match the configured release',
        );
      }
      for (const contract of Object.values(buildInventory)) {
        contracts.add(contract);
      }
    }
  }
  for (const contract of contracts) {
    finalizeContractLineage(contract);
  }
  const services = Layer.mergeAll(
    Layer.succeed(System, system),
    NanoIdFactory,
    UlidMonotonicFactory,
  );
  const runtime: ISystemConfig = {
    system,
    managedRuntime: ManagedRuntime.make(
      Layer.effectContext(
        Layer.build(services).pipe(
          Effect.map(context => Context.makeUnsafe<unknown>(context.mapUnsafe)),
        ),
      ),
    ),
    ...(config.telemetry === undefined ? {} : { telemetry: config.telemetry }),
  };
  configureAuthoredWorker(runtime, config.systemSpecHash);
  return runtime;
}
