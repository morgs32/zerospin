import { readFile } from 'node:fs/promises';
import { isBuiltin } from 'node:module';

import type { IAnyAggregateRelease } from '@zerospin/core/aggregate/types';
import { makeReleaseSpec } from '@zerospin/core/declaration/makeReleaseSpec';
import type { IAnyServiceRelease } from '@zerospin/core/service/types';
import type { IOwnerRelease } from '@zerospin/core/system/ownerReleaseDeployment';
import type { ISystem } from '@zerospin/core/system/types';
import { makeZerospinError } from '@zerospin/error';
import { mapValues } from 'es-toolkit';
import ts from 'typescript';

export interface IReleaseSource {
  modulePath: string;
  exportName: string;
}

export interface ILoadedOwnerRelease {
  release: IOwnerRelease;
  releaseSpec: ReturnType<typeof makeReleaseSpec>;
  source: IReleaseSource;
}

export interface ILoadedAgentRelease {
  release: IOwnerRelease & { agentName: string; agentVersion: number };
  source: IReleaseSource;
}

async function namedImports(modulePath: string) {
  const source = ts.createSourceFile(
    modulePath,
    await readFile(modulePath, 'utf8'),
    ts.ScriptTarget.Latest,
  );
  return source.statements.flatMap(statement => {
    if (
      !ts.isImportDeclaration(statement) ||
      !ts.isStringLiteral(statement.moduleSpecifier)
    ) {
      return [];
    }
    const clause = statement.importClause;
    const bindings = clause?.namedBindings;
    if (clause?.isTypeOnly || !bindings || !ts.isNamedImports(bindings)) {
      return [];
    }
    const specifier = statement.moduleSpecifier.text;
    if (isBuiltin(specifier)) return [];
    return bindings.elements
      .filter(element => !element.isTypeOnly)
      .map(element => ({
        specifier,
        exportName: (element.propertyName ?? element.name).text,
      }));
  });
}

/** Compare native release objects within the same graph that evaluated makeSystem. */
export async function loadReleaseSources(props: {
  system: ISystem;
  configPath: string;
  resolveModule: (specifier: string, importer: string) => string;
  loadModule: (modulePath: string) => Promise<unknown>;
}) {
  const { system, configPath, resolveModule, loadModule } = props;
  if (
    !Object.keys(system.aggregates).length &&
    !Object.keys(system.services).length
  ) {
    return { ownerReleases: [], agentReleases: [] };
  }
  let systemPath: string | undefined;
  for (const entry of await namedImports(configPath)) {
    if (entry.exportName !== 'system') continue;
    const modulePath = resolveModule(entry.specifier, configPath);
    const declaration = await loadModule(modulePath);
    if (
      declaration &&
      typeof declaration === 'object' &&
      Reflect.get(declaration, 'system') === system
    ) {
      systemPath = modulePath;
      break;
    }
  }
  if (!systemPath) {
    throw makeZerospinError({
      code: 'deploy-invalid-config',
      message: `Import the configured System as a named system export in ${configPath}.`,
    });
  }
  const sources = new Map<unknown, IReleaseSource>();
  for (const { specifier, exportName } of await namedImports(systemPath)) {
    const modulePath = resolveModule(specifier, systemPath);
    const imported = await loadModule(modulePath);
    if (
      typeof imported === 'object' &&
      imported !== null &&
      Object.hasOwn(imported, exportName)
    ) {
      sources.set(Reflect.get(imported, exportName), {
        modulePath,
        exportName,
      });
    }
  }
  function requireSource(release: unknown, identity: string) {
    const source = sources.get(release);
    if (!source) {
      throw makeZerospinError({
        code: 'zerospin-release-source-missing',
        message: `Import the registered release ${identity} as a named export in ${systemPath}.`,
      });
    }
    return source;
  }
  const ownerReleases: ILoadedOwnerRelease[] = [];
  function addOwner(
    release: IAnyAggregateRelease | IAnyServiceRelease,
    binding: IOwnerRelease,
    identity: string,
  ) {
    ownerReleases.push({
      release: binding,
      source: requireSource(release, identity),
      releaseSpec: makeReleaseSpec(release),
    });
  }
  mapValues(system.aggregates, (owner, aggregateName) =>
    mapValues(owner.releases, (release, version) =>
      addOwner(
        release,
        { aggregateName, aggregateVersion: Number(version) },
        `aggregates.${aggregateName}[${version}]`,
      ),
    ),
  );
  mapValues(system.services, (owner, serviceName) =>
    mapValues(owner.releases, (release, version) =>
      addOwner(
        release,
        { serviceName, serviceVersion: Number(version) },
        `services.${serviceName}[${version}]`,
      ),
    ),
  );
  const agentReleases: ILoadedAgentRelease[] = [];
  mapValues(system.aggregateAgents, (agents, aggregateName) =>
    mapValues(agents, (registry, agentName) =>
      mapValues(registry.releases, (agent, version) => {
        const { aggregateVersion } = agent;
        agentReleases.push({
          release: {
            aggregateName,
            aggregateVersion,
            agentName,
            agentVersion: Number(version),
          },
          source: requireSource(
            agent,
            `aggregates.${aggregateName}[${aggregateVersion}].${agentName}[${version}]`,
          ),
        });
      }),
    ),
  );
  mapValues(system.serviceAgents, (agents, serviceName) =>
    mapValues(agents, (registry, agentName) =>
      mapValues(registry.releases, (agent, version) => {
        const { serviceVersion } = agent;
        agentReleases.push({
          release: {
            serviceName,
            serviceVersion,
            agentName,
            agentVersion: Number(version),
          },
          source: requireSource(
            agent,
            `services.${serviceName}[${serviceVersion}].${agentName}[${version}]`,
          ),
        });
      }),
    ),
  );
  return { ownerReleases, agentReleases };
}
