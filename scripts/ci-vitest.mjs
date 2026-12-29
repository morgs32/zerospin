import { spawnSync } from 'node:child_process';
import { globSync } from 'node:fs';

import { mapValues } from 'es-toolkit';

const system = 'packages/system-worker';
const services = system + '/tests/service-*';
const actors = system + '/tests/service-actor-*';
const agents = system + '/tests/agent-*';
const aggregates = system + '/tests/aggregate-*';
const core = ['packages/core', 'packages/browser'];
const tools = ['packages/cli', 'packages/sdk', 'packages/native'];

export function vitestGroups() {
  const groups = {
    service: globSync(services, { exclude: [actors] }),
    agents: globSync([agents, actors]),
    aggregate: globSync(aggregates),
    runtime: [
      system + '/src',
      ...globSync(system + '/tests/*/', {
        exclude: [services, agents, aggregates],
      }),
    ],
    core,
    tools,
    remaining: [
      'examples',
      'scripts',
      ...globSync('packages/*', { exclude: [system, ...core, ...tools] }),
    ],
  };
  const filters = mapValues(groups, paths => paths.map(path => path + '/'));
  filters.runtime.push(...globSync(system + '/tests/*.spec.{ts,tsx,mjs}'));
  return filters;
}

if (import.meta.main) {
  const [group, ...extra] = process.argv.slice(2);
  const groups = vitestGroups();
  if (extra.length || !Object.hasOwn(groups, group) || !groups[group].length) {
    throw new Error(
      'Expected one populated Vitest group: ' + Object.keys(groups).join(', '),
    );
  }
  const result = spawnSync('vitest', ['run', ...groups[group]], {
    stdio: 'inherit',
  });
  if (result.error) throw result.error;
  process.exitCode = result.status ?? 1;
}
