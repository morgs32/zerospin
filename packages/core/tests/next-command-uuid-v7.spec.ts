import { expect, it } from 'vitest';

import { nextCommandUuidV7 } from '../src/contracts/nextCommandUuidV7.ts';

it('resumes a UUIDv7 sequence across clock stalls, regressions and exhaustion', () => {
  const previous = '00000000-002a-7ffd-89ab-000000000000';
  const sameTime = nextCommandUuidV7(previous, 42);
  expect(sameTime).toMatch(/^00000000-002a-7ffe-[89ab]/u);
  const clockMovedBack = nextCommandUuidV7(sameTime, 40);
  expect(clockMovedBack).toMatch(/^00000000-002a-7fff-[89ab]/u);
  const rollover = nextCommandUuidV7(clockMovedBack, 41);
  expect(rollover).toMatch(/^00000000-002b-7[0-9a-f]{3}-[89ab]/u);
  expect(nextCommandUuidV7(rollover, 50)).toMatch(/^00000000-0032-7/u);
});

it.each([
  { previous: null, now: -1 },
  { previous: null, now: 0.5 },
  { previous: null, now: 2 ** 48 },
  { previous: 'ffffffff-ffff-7fff-89ab-000000000000', now: 0 },
])(
  'rejects an invalid UUIDv7 time at $now after $previous',
  ({ previous, now }) => {
    expect(() => nextCommandUuidV7(previous, now)).toThrow(
      new RangeError('Command timestamp exceeds the UUIDv7 timestamp range'),
    );
  },
);
