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
    cohort: [],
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
  filters.cohort = ["service-time","service-time-replay-clock","service-materialization","aggregate-history-fanout","aggregate-history-fanout-root","agent-node-service","agent-node-service-split","native-system-api-colocated","aggregate-adapter-failures-pinned"].flatMap(n=>["--project","workerd/"+n]);
  filters.runtime.push(...globSync(system + '/tests/*.spec.{ts,tsx,mjs}'));
  return filters;
}

export function selectVitestGroups(args, groups) {
  const names = args.length ? args : Object.keys(groups);
  const invalid = names.filter(
    name => !Object.hasOwn(groups, name) || !groups[name].length,
  );
  if (invalid.length) {
    throw new Error(
      `Unknown or empty Vitest group(s): ${invalid.join(', ')}. Choose from: ${Object.keys(groups).join(', ')}`,
    );
  }
  if (new Set(names).size !== names.length) {
    throw new Error('Specify each Vitest group only once');
  }
  return names;
}

export function runVitestGroups(args) {
  const groups = vitestGroups();
  let exitCode = 0;
  for (const name of selectVitestGroups(args, groups)) {
    console.log(`\nVitest · ${name}`);
    const result = spawnSync('node', ['--import','./probe.mjs','node_modules/vitest/vitest.mjs','run', ...groups[name]], {
      stdio: 'inherit',
    });
    if (result.error) throw result.error;
    if (exitCode === 0) exitCode = result.status ?? 1;
  }
  return exitCode;
}

if (import.meta.main) process.exitCode = runVitestGroups(process.argv.slice(2));
