import { mapValues } from 'es-toolkit';

import type {
  IAggregateRegistryEntry,
  IServiceRegistryEntry,
  ISystem,
} from '../../types.ts';

type IRegisteredService<REGISTRY> = {
  [K in keyof REGISTRY]: REGISTRY[K] extends { releases: infer VERSIONS }
    ? VERSIONS[keyof VERSIONS]
    : never;
}[keyof REGISTRY];

export type ICheckedServiceApiDependencies<RELEASE, SERVICES> =
  RELEASE extends { external: infer EXTERNAL }
    ? {
        external: {
          [K in keyof EXTERNAL]: EXTERNAL[K] extends {
            external: { serviceApis?: infer DEPS };
          }
            ? string extends keyof DEPS
              ? unknown
              : {
                  external: {
                    serviceApis?: {
                      [A in keyof DEPS]: {
                        release: IRegisteredService<SERVICES>;
                      };
                    };
                  };
                }
            : unknown;
        };
      }
    : unknown;

export function validatePinnedApiReads(system: ISystem) {
  const validate = (owner: IAggregateRegistryEntry | IServiceRegistryEntry) =>
    mapValues(owner.releases, release => {
      for (const grant of release.aggregateApiGrants ?? []) {
        const api =
          system.aggregates[grant.aggregateName]?.releases[
            grant.aggregateVersion
          ]?.api;
        for (const method of grant.methods) {
          if (!api || !Object.hasOwn(api, method)) {
            throw new Error(
              `${release.name}@${release.version} requires undeclared Aggregate API method ${grant.aggregateName}@${grant.aggregateVersion}.${method}`,
            );
          }
        }
      }
      mapValues(release.actors, actor => {
        if (actor.kind !== 'aggregate' || !actor.sessionAccess) return;
        mapValues(
          actor.sessionAccess.aggregateApis ?? {},
          (provider, alias) => {
            if (
              !Object.hasOwn(system.aggregates, provider.name) ||
              system.aggregates[provider.name]?.releases[provider.version] !==
                provider ||
              Object.keys(provider.api).length === 0
            ) {
              throw new Error(
                `${release.name}@${release.version}.${actor.name}.sessionAccess.${alias} requires the exact ${provider.name}@${provider.version} release with a declared API`,
              );
            }
          },
        );
      });
      mapValues(release.external, contract =>
        mapValues(
          contract.external?.serviceApis ?? {},
          ({ release: service, methods }) => {
            if (
              system.services[service.name]?.releases[service.version] !==
                service ||
              !methods.length ||
              methods.some(method => !Object.hasOwn(service.api, method))
            ) {
              throw new Error(
                `${release.name}@${release.version}.${contract.commandName} requires registered methods of the exact ${service.name}@${service.version} release`,
              );
            }
          },
        ),
      );
    });
  mapValues(system.aggregates, validate);
  mapValues(system.services, validate);
}
