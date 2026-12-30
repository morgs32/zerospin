import { mapValues } from 'es-toolkit';
import '@zerospin/server-only';

import type { IAggregateReleaseIdentity } from '../../../aggregate/types.ts';
import { finalizeContractLineage } from '../../../contracts/make/constructContractRelease.ts';
import { executionContracts } from '../../../declaration/assembleOwnerContracts.ts';
import type {
  IAggregateRegistryEntry,
  IServiceRegistryEntry,
  ISystem,
} from '../../types.ts';

import { decodeSystemProps } from './decodeSystemProps/decodeSystemProps.ts';
import { validateActorVersions } from './validateActorVersions.ts';
import {
  validateAgentReleases,
  type ICheckedAgentGrants,
} from './validateAgentReleases.ts';
import { validateAggregateContractVersions } from './validateAggregateContractVersions.ts';
import { validateCommandOperations } from './validateCommandOperations.ts';
import { validateDeclarationMetadata } from './validateDeclarationMetadata.ts';
import {
  validatePinnedApiReads,
  type ICheckedServiceApiDependencies,
} from './validatePinnedApiReads.ts';
import { validateReleaseRegistries } from './validateReleaseRegistries.ts';
import { validateServiceContractVersions } from './validateServiceContractVersions.ts';
import { validateServiceModelOwnership } from './validateServiceModelOwnership.ts';
import {
  validateSubscriptions,
  type ICheckedSubscriptions,
} from './validateSubscriptions.ts';

type ICheckedAggregateReleases<NAME extends string, RELEASES, SERVICES> = {
  [V in keyof RELEASES]: ICheckedServiceApiDependencies<RELEASES[V], SERVICES> &
    ICheckedSubscriptions<RELEASES[V], SERVICES, 'service'> & {
      name: NAME;
      version: V extends number ? V : never;
      branchFrom?: IAggregateReleaseIdentity<NAME, keyof RELEASES & number>;
      rebuildFrom?: IAggregateReleaseIdentity<NAME, keyof RELEASES & number>;
    };
};

export function makeSystem<
  SYSTEM_NAME extends string,
  const AGGREGATES extends Record<string, IAggregateRegistryEntry>,
  const SERVICES extends Record<string, IServiceRegistryEntry> = {},
>(props: {
  name: SYSTEM_NAME;
  aggregates: AGGREGATES & {
    [N in keyof NoInfer<AGGREGATES> & string]: {
      releases: ICheckedAggregateReleases<
        N,
        AGGREGATES[N]['releases'],
        NoInfer<SERVICES>
      >;
      agents?: ICheckedAgentGrants<
        NoInfer<AGGREGATES[N]>,
        { aggregateName: N },
        'aggregateVersion'
      >;
    } & Record<
      Exclude<keyof AGGREGATES[N], keyof IAggregateRegistryEntry>,
      never
    >;
  };
  services?: SERVICES & {
    [N in keyof NoInfer<AGGREGATES> as string extends N ? never : N]?: never;
  } & {
    [N in keyof NoInfer<SERVICES> & string]: {
      releases: {
        [V in keyof SERVICES[N]['releases']]: ICheckedServiceApiDependencies<
          SERVICES[N]['releases'][V],
          NoInfer<SERVICES>
        > &
          ICheckedSubscriptions<
            SERVICES[N]['releases'][V],
            NoInfer<AGGREGATES>,
            'aggregate'
          > & {
            name: N;
            version: V extends number ? V : never;
          };
      };
      agents?: ICheckedAgentGrants<
        NoInfer<SERVICES[N]>,
        { serviceName: N },
        'serviceVersion'
      >;
    } & Record<Exclude<keyof SERVICES[N], keyof IServiceRegistryEntry>, never>;
  };
}): ISystem<AGGREGATES, SERVICES, SYSTEM_NAME>;
/*
 * makeSystem validates the executable graph before makeSystemSpec projects portable
 * facts. A failed composition must leave the author's contract lineage open for
 * correction.
 *
 * 1. Resolve declarations and release identities.
 * 2. Check operations, grants and dependencies.
 * 3. Finalize both families' contract lineages.
 */
export function makeSystem(props: unknown): ISystem {
  // 1 — Validate owner registries first so version checks use the declarations
  // reachable from this System.
  const system = decodeSystemProps(props);
  validateDeclarationMetadata(system);
  validateReleaseRegistries(system);
  validateAggregateContractVersions(system);
  validateServiceContractVersions(system);

  // 2 — A valid version in isolation can still refer to an unregistered command,
  // read method or model in this composition.
  validateSubscriptions(system);
  validateCommandOperations(system);
  validatePinnedApiReads(system);
  validateActorVersions(system);
  validateServiceModelOwnership(system);
  validateAgentReleases(system);

  // 3 — Complete all checks before sealing any lineage. A later upgrade would
  // change the codecs reachable from an already composed System.
  mapValues(system.aggregates, releases =>
    mapValues(releases.releases, release =>
      mapValues(executionContracts(release), finalizeContractLineage),
    ),
  );
  mapValues(system.services, releases =>
    mapValues(releases.releases, release =>
      mapValues(executionContracts(release), finalizeContractLineage),
    ),
  );
  return system;
}
