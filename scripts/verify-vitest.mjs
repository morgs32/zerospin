import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { relative } from 'node:path';
import { stripVTControlCharacters } from 'node:util';

import { mapValues } from 'es-toolkit';

import { vitestGroups } from './ci-vitest.mjs';

export function executedModules(log, run) {
  const marker = `vitest-module ${run} `;
  return stripVTControlCharacters(log)
    .split('\n')
    .filter(line => line.includes(marker))
    .map(line => JSON.parse(line.slice(line.indexOf(marker) + marker.length)));
}

function key({ projectName, file }) {
  return JSON.stringify([projectName, relative(process.cwd(), file)]);
}

export function verifyVitest(discovery, observed) {
  const expected = new Set(discovery.map(key));
  if (!expected.size || expected.size !== discovery.length)
    throw new Error(
      'Workspace discovery must contain unique project/file pairs',
    );

  const seen = new Set();
  const errors = [];
  for (const pair of observed.map(key)) {
    if (seen.has(pair)) errors.push(`Duplicate ${pair}`);
    else if (!expected.has(pair)) errors.push(`Unexpected ${pair}`);
    seen.add(pair);
  }
  for (const pair of expected) {
    if (!seen.has(pair)) errors.push(`Missing ${pair}`);
  }
  if (errors.length) throw new Error(errors.join('\n'));
}

function discover(owner, filters = []) {
  return JSON.parse(
    execFileSync(
      'pnpm',
      ['exec', 'vitest', 'list', '--filesOnly', ...filters, '--json'],
      {
        env: { ...process.env, ZEROSPIN_TEST_OWNER: owner },
      },
    ),
  );
}

function discoverOwners() {
  const { graph } = JSON.parse(
    execFileSync('pnpm', ['nx', 'graph', '--print']),
  );
  const scopes = mapValues(graph.nodes, ({ data }) => {
    if (!data.targets.test) return [];
    const owner =
      data.root === '.'
        ? 'scripts'
        : data.targets.test.options.env.ZEROSPIN_TEST_OWNER;
    if (!owner) throw new Error(`Missing test scope for ${data.name}`);
    return discover(owner);
  });
  return Object.values(scopes).flat();
}

if (import.meta.main) {
  const [run] = process.argv.slice(2);
  if (!run)
    throw new Error('Specify owners, groups or a Vitest run identifier');
  const discovery = discover();
  let observed;
  if (run === 'owners') observed = discoverOwners();
  else if (run === 'groups') {
    observed = Object.values(vitestGroups()).flatMap(filters =>
      discover(undefined, filters),
    );
  } else observed = executedModules(readFileSync(0, 'utf8'), run);
  verifyVitest(discovery, observed);
  console.log(
    `${run} matched all ${discovery.length} project/file pairs exactly once`,
  );
}
