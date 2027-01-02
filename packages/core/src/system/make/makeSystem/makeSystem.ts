import type {
  IAggregateReleaseIdentity,
  IAnyAggregateRelease,
} from '../../../aggregate/types.ts';
import { finalizeContractLineage } from '../../../contracts/make/constructContractRelease.ts';
import { releaseContractDefinitions } from '../../../declaration/executionContracts.ts';
import type { IAnyServiceRelease } from '../../../service/types.ts';
import type { ISystem } from '../../types.ts';

import { decodeSystemProps } from './decodeSystemProps/decodeSystemProps.ts';
import type { IRetiredRelease } from './retired.ts';
import { validateActorVersions } from './validateActorVersions.ts';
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

export { retired } from './retired.ts';

type IAuthoredOwner<RELEASE> = Readonly<{
  releases: Readonly<Record<number, RELEASE | IRetiredRelease<RELEASE>>>;
  scheduleDispatcher?: number;
}>;

type IUnwrappedRelease<ENTRY> =
  ENTRY extends IRetiredRelease<infer RELEASE> ? RELEASE : ENTRY;

type INormalizedRegistry<
  REGISTRY extends Record<string, IAuthoredOwner<unknown>>,
> = {
  readonly [N in keyof REGISTRY]: Omit<REGISTRY[N], 'releases'> & {
    readonly releases: {
      readonly [V in keyof REGISTRY[N]['releases']]: IUnwrappedRelease<
        REGISTRY[N]['releases'][V]
      >;
    };
    readonly scheduleDispatcher?: number;
  } & (Extract<
      REGISTRY[N]['releases'][keyof REGISTRY[N]['releases']],
      IRetiredRelease<unknown>
    > extends never
      ? {}
      : { readonly retiredReleases?: readonly number[] });
};

type ICheckedRegistration<ENTRY, CHECKED> =
  ENTRY extends IRetiredRelease<unknown> ? IRetiredRelease<CHECKED> : CHECKED;

type ICheckedAggregateReleases<NAME extends string, RELEASES, SERVICES> = {
  [V in keyof RELEASES]: ICheckedRegistration<
    RELEASES[V],
    ICheckedServiceApiDependencies<IUnwrappedRelease<RELEASES[V]>, SERVICES> &
      ICheckedSubscriptions<
        IUnwrappedRelease<RELEASES[V]>,
        SERVICES,
        'service'
      > & {
        name: NAME;
        version: V extends number ? V : never;
        branchFrom?: IAggregateReleaseIdentity<NAME, keyof RELEASES & number>;
        rebuildFrom?: IAggregateReleaseIdentity<NAME, keyof RELEASES & number>;
      }
  >;
};

type ICheckedServiceReleases<
  NAME extends string,
  RELEASES,
  AGGREGATES,
  SERVICES,
> = {
  [V in keyof RELEASES]: ICheckedRegistration<
    RELEASES[V],
    ICheckedServiceApiDependencies<IUnwrappedRelease<RELEASES[V]>, SERVICES> &
      ICheckedSubscriptions<
        IUnwrappedRelease<RELEASES[V]>,
        AGGREGATES,
        'aggregate'
      > & {
        name: NAME;
        version: V extends number ? V : never;
      }
  >;
};

export function makeSystem<
  SYSTEM_NAME extends string,
  const AGGREGATES extends Record<string, IAuthoredOwner<IAnyAggregateRelease>>,
  const SERVICES extends Record<string, IAuthoredOwner<IAnyServiceRelease>> =
    {},
>(props: {
  name: SYSTEM_NAME;
  aggregates: AGGREGATES & {
    [N in keyof NoInfer<AGGREGATES> & string]: {
      releases: ICheckedAggregateReleases<
        N,
        AGGREGATES[N]['releases'],
        INormalizedRegistry<NoInfer<SERVICES>>
      >;
    } & Record<
      Exclude<keyof AGGREGATES[N], keyof IAuthoredOwner<unknown>>,
      never
    >;
  };
  services?: SERVICES & {
    [N in keyof NoInfer<AGGREGATES> as string extends N ? never : N]?: never;
  } & {
    [N in keyof NoInfer<SERVICES> & string]: {
      releases: ICheckedServiceReleases<
        N,
        SERVICES[N]['releases'],
        INormalizedRegistry<NoInfer<AGGREGATES>>,
        INormalizedRegistry<NoInfer<SERVICES>>
      >;
    } & Record<
      Exclude<keyof SERVICES[N], keyof IAuthoredOwner<unknown>>,
      never
    >;
  };
}): ISystem<
  INormalizedRegistry<AGGREGATES>,
  INormalizedRegistry<SERVICES>,
  SYSTEM_NAME
>;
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

  // 3 — Complete all checks before sealing any lineage. A later upgrade would
  // change the codecs reachable from an already composed System.
  for (const owner of [
    ...Object.values(system.aggregates),
    ...Object.values(system.services),
  ]) {
    for (const release of Object.values(owner.releases)) {
      for (const contract of releaseContractDefinitions(release)) {
        finalizeContractLineage(contract);
      }
    }
  }
  return system;
}
