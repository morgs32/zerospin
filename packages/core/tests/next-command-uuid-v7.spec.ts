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
