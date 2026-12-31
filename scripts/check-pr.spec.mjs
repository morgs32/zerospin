import { spawnSync } from 'node:child_process';

import { beforeEach, expect, it, vi } from 'vitest';

import { checkPr } from './check-pr.mjs';
import {
  runVitestGroups,
  selectVitestGroups,
  vitestGroups,
} from './ci-vitest.mjs';

vi.mock('node:child_process', () => ({ spawnSync: vi.fn() }));

beforeEach(() => {
  vi.mocked(spawnSync).mockReset().mockReturnValue({ status: 0 });
});

it('schedules all default checks in one Nx graph', () => {
  expect(checkPr([])).toBe(0);
  expect(spawnSync).toHaveBeenCalledExactlyOnceWith(
    'pnpm',
    [
      'exec',
      'nx',
      'run-many',
      '-t',
      'format:check',
      'lint',
      'ts',
      'test-types',
      'ci-vitest',
      '--exclude=@zerospin/swift',
      '--outputStyle=stream',
    ],
    { stdio: 'inherit' },
  );
});

it.each([{ prefix: [] }, { prefix: ['--'] }])(
  'forwards only the selected groups with prefix $prefix',
  ({ prefix }) => {
    expect(checkPr([...prefix, 'aggregate', 'runtime', 'remaining'])).toBe(0);
    expect(spawnSync).toHaveBeenCalledExactlyOnceWith(
      'pnpm',
      [
        'exec',
        'nx',
        'run',
        'zerospin:ci-vitest',
        '--outputStyle=stream',
        '--',
        'aggregate',
        'runtime',
        'remaining',
      ],
      { stdio: 'inherit' },
    );
  },
);

it.each([
  { args: ['--'], error: 'Specify a Vitest group after --' },
  {
    args: ['aggregate', 'missing'],
    error: 'Unknown or empty Vitest group(s): missing',
  },
  { args: ['--', '--help'], error: 'Unknown or empty Vitest group(s): --help' },
  {
    args: ['runtime', 'runtime'],
    error: 'Specify each Vitest group only once',
  },
])('rejects $args before scheduling Nx', ({ args, error }) => {
  expect(() => checkPr(args)).toThrow(error);
  expect(spawnSync).not.toHaveBeenCalled();
});

it('rejects a known group with no filters', () => {
  expect(() => selectVitestGroups(['empty'], { empty: [] })).toThrow(
    'Unknown or empty Vitest group(s): empty',
  );
});

it.each([
  { status: 17, expected: 17 },
  { status: null, expected: 1 },
])('maps Nx status $status to exit code $expected', ({ status, expected }) => {
  vi.mocked(spawnSync).mockReturnValue({ status });
  expect(checkPr(['core'])).toBe(expected);
});

it('runs all CI groups independently even when one fails', () => {
  const groups = vitestGroups();
  vi.mocked(spawnSync).mockReturnValueOnce({ status: 9 });
  expect(runVitestGroups([])).toBe(9);
  expect(vi.mocked(spawnSync).mock.calls).toEqual(
    Object.values(groups).map(filters => [
      'vitest',
      ['run', ...filters],
      { stdio: 'inherit' },
    ]),
  );
});

it('runs selected groups in order and reports a terminated Vitest process', () => {
  const { runtime, aggregate } = vitestGroups();
  vi.mocked(spawnSync).mockReturnValueOnce({ status: null });
  expect(runVitestGroups(['runtime', 'aggregate'])).toBe(1);
  expect(vi.mocked(spawnSync).mock.calls).toEqual(
    [runtime, aggregate].map(filters => [
      'vitest',
      ['run', ...filters],
      { stdio: 'inherit' },
    ]),
  );
});

it('surfaces a failure to start a child process', () => {
  const error = new Error('spawn failed');
  vi.mocked(spawnSync).mockReturnValue({ error });
  expect(() => checkPr([])).toThrow(error);
  expect(() => runVitestGroups(['core'])).toThrow(error);
});
