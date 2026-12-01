import { expect, it } from 'vitest';

import { makeSystem } from '../src/system/make/makeSystem/makeSystem.ts';

it('preserves the executable router on the authored System', () => {
  const api = { fetch: () => new Response('team attachment') };
  expect(makeSystem({ name: 'team-chatroom', aggregates: {}, api }).api).toBe(api);
});
