import fs from 'node:fs/promises';
import { createRequire } from 'node:module';
import path from 'node:path';

import { getOwnerReleaseBindingName } from '@zerospin/core/system/ownerReleaseDeployment';
import { makeZerospinError } from '@zerospin/error';

import type { IReleaseSource } from '../loadReleaseSources.js';

import type { IWranglerDeploymentWorkspace } from './deploymentTypes.js';
import { agentWorkerName, type IDeploymentAgent } from './planAgentWorkers.js';

const require = createRequire(import.meta.url);

function importRelease(source: IReleaseSource, alias: string) {
  return `import { ${JSON.stringify(source.exportName)} as ${alias} } from ${JSON.stringify(source.modulePath)};`;
}

/** Bind an Agent's declared observer releases and the owner code required to execute them. */
export async function writeAgentWorkerEntrypoint(
  { directory, project }: IWranglerDeploymentWorkspace,
  agent: IDeploymentAgent,
): Promise<string> {
  const { agentName } = agent;
  const { systemSpec } = project;
  const aggregate = 'aggregateName' in agent;
  const family = aggregate ? 'Aggregate' : 'Service';
  const ownerName = aggregate ? agent.aggregateName : agent.serviceName;
  const selection = aggregate
    ? systemSpec.aggregateAgents[ownerName]?.[agentName]
    : systemSpec.serviceAgents[ownerName]?.[agentName];
  const declarations =
    (aggregate ? systemSpec.aggregates : systemSpec.services)[ownerName]
      ?.agentVersions[agentName] ?? {};
  const imports: string[] = [];
  const owners = new Map<number, string>();
  const agents: string[] = [];
  for (const declaration of Object.values(declarations)) {
    const ownerVersion = declaration.ownerReleaseVersion;
    const release = aggregate
      ? { aggregateName: ownerName, aggregateVersion: ownerVersion }
      : { serviceName: ownerName, serviceVersion: ownerVersion };
    const binding = getOwnerReleaseBindingName(release);
    const owner = project.ownerReleases.find(
      entry => getOwnerReleaseBindingName(entry.release) === binding,
    );
    const authored = project.agentReleases.find(
      entry =>
        entry.release.agentName === agentName &&
        entry.release.agentVersion === declaration.agentVersion &&
        getOwnerReleaseBindingName(entry.release) === binding,
    );
    if (!owner || !authored) {
      throw makeZerospinError({
        code: 'deploy-invalid-config',
        message: `Missing authored release source for ${ownerName}/${agentName}@${declaration.agentVersion}.`,
      });
    }
    if (!owners.has(ownerVersion)) {
      const alias = `ownerV${ownerVersion}`;
      imports.push(importRelease(owner.source, alias));
      owners.set(ownerVersion, alias);
    }
    const alias = `agentV${declaration.agentVersion}`;
    imports.push(importRelease(authored.source, alias));
    agents.push(`${declaration.agentVersion}: ${alias}`);
  }

  const workerName = agentWorkerName(
    project.instanceId,
    systemSpec.systemName,
    agent,
  );
  const main = path.join(directory, workerName + '.js');
  const ownerRegistry =
    owners.size === 0
      ? '{}'
      : `{ [${JSON.stringify(ownerName)}]: { releases: { ${Array.from(owners, ([version, alias]) => `${version}: ${alias}`).join(', ')} } } }`;
  const active =
    selection === undefined ? '' : `, active: ${selection.agentVersion}`;
  const agentRegistry =
    agents.length === 0
      ? '{}'
      : `{ [${JSON.stringify(ownerName)}]: { [${JSON.stringify(agentName)}]: { releases: { ${agents.join(', ')} }${active} } } }`;
  const config = [
    "import { env } from 'cloudflare:workers';",
    `import { makeConfig } from ${JSON.stringify(require.resolve('@zerospin/core/system/make/makeConfig'))};`,
    `import { finalizeContractLineage } from ${JSON.stringify(require.resolve('@zerospin/core/contracts/make/constructContractRelease'))};`,
    ...imports,
    ...Array.from(
      owners.values(),
      alias =>
        `Object.values(${alias}.contracts).forEach(finalizeContractLineage);`,
    ),
    'export default makeConfig({',
    `  systemId: ${JSON.stringify(project.generatedConfig.vars.ZEROSPIN_SYSTEM_ID)},`,
    '  telemetry: env.ZEROSPIN_TELEMETRY,',
    '  system: {',
    `    name: ${JSON.stringify(systemSpec.systemName)},`,
    `    aggregates: ${aggregate ? ownerRegistry : '{}'},`,
    `    services: ${aggregate ? '{}' : ownerRegistry},`,
    `    aggregateAgents: ${aggregate ? agentRegistry : '{}'},`,
    `    serviceAgents: ${aggregate ? '{}' : agentRegistry},`,
    '  },',
    '});',
    '',
  ].join('\n');
  await fs.writeFile(main + '.config.js', config, { mode: 0o600 });
  await fs.writeFile(
    main,
    `export { default, ${family}AgentNodeRepo, ${family}AgentVersionRepo, ${family}AgentVersionChain } from ${JSON.stringify(project.agentWorkerMain)};\n`,
    { mode: 0o600 },
  );
  return main;
}
