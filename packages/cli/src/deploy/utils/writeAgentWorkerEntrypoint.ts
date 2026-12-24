import fs from 'node:fs/promises';
import { createRequire } from 'node:module';

import { makeZerospinError } from '@zerospin/error';
import { isEqual } from 'es-toolkit';

import { compileWorker } from '../compileWorker.js';
import type { ILoadedAgentRelease } from '../loadReleaseSources.js';

const require = createRequire(import.meta.url);

/** The selected Agent carries its schedule dependencies. Its owner runs separately. */
export async function compileAgentWorker(props: {
  directory: string;
  entrypoint: string;
  workerName: string;
  agentReleases: readonly ILoadedAgentRelease[];
  agent: ILoadedAgentRelease['release'];
}) {
  const { agent, agentReleases, entrypoint, directory, workerName } = props;
  const family = 'aggregateName' in agent ? 'Aggregate' : 'Service';
  const authored = agentReleases.find(({ release }) => isEqual(release, agent));
  if (!authored) {
    throw makeZerospinError({
      code: 'deploy-invalid-config',
      message: `Missing selected Agent for ${workerName}.`,
    });
  }
  const factory = `make${family}AgentWorker`;
  const repo = `${family}AgentRepo`;
  await fs.writeFile(
    entrypoint,
    [
      `import { ${factory} } from ${JSON.stringify(require.resolve('@zerospin/agent-worker/' + factory))};`,
      `import { ${JSON.stringify(authored.source.exportName)} as agentRelease } from ${JSON.stringify(authored.source.modulePath)};`,
      `const { AgentWorker, ${repo} } = ${factory}({ agentRelease });`,
      'export default AgentWorker;',
      `export { ${repo} };`,
    ].join('\n'),
    { mode: 0o600 },
  );
  return compileWorker({
    projectDirectory: directory,
    entrypoint,
    workerName,
    agentSources: agentReleases.map(release => release.source),
  });
}
