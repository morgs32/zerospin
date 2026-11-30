import fs from 'node:fs/promises';
import { createRequire } from 'node:module';

import { getOwnerReleaseBindingName } from '@zerospin/core/system/ownerReleaseDeployment';
import { makeZerospinError } from '@zerospin/error';
import { isEqual } from 'es-toolkit';

import { compileWorker } from '../compileWorker.js';
import type {
  ILoadedAgentRelease,
  ILoadedOwnerRelease,
} from '../loadReleaseSources.js';

const require = createRequire(import.meta.url);

/** Emit the selected Agent and its exact owner as ordinary ESM imports. */
export async function compileAgentWorker(props: {
  directory: string;
  entrypoint: string;
  workerName: string;
  ownerReleases: readonly ILoadedOwnerRelease[];
  agentReleases: readonly ILoadedAgentRelease[];
  agent: ILoadedAgentRelease['release'];
}) {
  const { agent, ownerReleases, agentReleases, entrypoint } = props;
  const aggregate = 'aggregateName' in agent;
  const family = aggregate ? 'Aggregate' : 'Service';
  const authored = agentReleases.find(({ release }) => isEqual(release, agent));
  const binding = getOwnerReleaseBindingName(agent);
  const owner = ownerReleases.find(
    ({ release }) => getOwnerReleaseBindingName(release) === binding,
  );
  if (!authored || !owner) {
    throw makeZerospinError({
      code: 'deploy-invalid-config',
      message: `Missing selected Agent or owner release for ${props.workerName}.`,
    });
  }
  const factory = 'make' + family + 'AgentWorker';
  const repos = ['NodeRepo', 'VersionRepo', 'VersionChain']
    .map(suffix => family + 'Agent' + suffix)
    .join(', ');
  const ownerParam = aggregate ? 'aggregateRelease' : 'serviceRelease';
  await fs.writeFile(
    entrypoint,
    [
      `import { ${factory} } from ${JSON.stringify(require.resolve('@zerospin/agent-worker/' + factory))};`,
      `import { ${JSON.stringify(authored.source.exportName)} as agentRelease } from ${JSON.stringify(authored.source.modulePath)};`,
      `import { ${JSON.stringify(owner.source.exportName)} as ${ownerParam} } from ${JSON.stringify(owner.source.modulePath)};`,
      `const { AgentWorker, ${repos} } = ${factory}({ agentRelease, ${ownerParam} });`,
      'export default AgentWorker;',
      `export { ${repos} };`,
    ].join('\n'),
    { mode: 0o600 },
  );
  return compileWorker({
    projectDirectory: props.directory,
    entrypoint,
    workerName: props.workerName,
    agentSources: agentReleases.map(release => release.source),
  });
}
