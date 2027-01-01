import { fileURLToPath } from 'node:url';

import { servePortlessFixture } from '../../../../tests/support/serveBrowserFixture.mjs';

export async function serveTeamWorkerd() {
  const route = 'api.team-chatroom.zerospin';
  const origin = 'https://' + route + '.localhost';
  const url = origin + '/browser/index.html';
  const server = await servePortlessFixture({
    url,
    title: 'Aggregate host fixture',
    route,
    cwd: fileURLToPath(new URL('../../../../', import.meta.url)),
    command: ['node', 'packages/browser/tests/browser/teamWorkerd.mjs'],
  });
  async function control(action, body) {
    const response = await fetch(origin + '/fixture/' + action, {
      method: 'POST',
      ...(body ? { body: JSON.stringify(body) } : {}),
      tls: { rejectUnauthorized: false },
    });
    if (!response.ok) {
      throw new Error('Team fixture ' + action + ' failed: ' + response.status);
    }
    return response.json();
  }
  try {
    await control('initialize');
    return {
      url,
      async addMembers(after, through) {
        for (let cursor = after; cursor < through; cursor += 20) {
          await control('add-members', {
            after: cursor,
            through: Math.min(cursor + 20, through),
          });
        }
      },
      removeFirstRecoveryMember: () => control('remove-first-recovery-member'),
      expire: () => control('expire'),
      history: () => control('history'),
      schedule: () => control('schedule'),
      scheduledAdmission: sourceIndex =>
        control('scheduled-admission', { sourceIndex }),
      [Symbol.asyncDispose]: server[Symbol.asyncDispose],
    };
  } catch (error) {
    await server[Symbol.asyncDispose]();
    throw error;
  }
}
