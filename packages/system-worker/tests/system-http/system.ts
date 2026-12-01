import { makeConfig } from '@zerospin/core/system/make/makeConfig';
import { makeSystem } from '@zerospin/core/system/make/makeSystem/makeSystem';
import { mediaLibraryStorage } from '@zerospin/media-library/server';
import * as Effect from 'effect/Effect';

// oxlint-disable-next-line eslint/no-restricted-imports -- Run the actual Team Chatroom System in this Workerd fixture.
import { system as teamChatroom } from '../../../../examples/team-chatroom/src/zerospin/system.ts';

export const teamV1 = teamChatroom.aggregates.team.releases[1];
const attachments = teamChatroom.services.attachments.releases[1];

export const system = makeSystem({
  name: teamChatroom.name,
  services: teamChatroom.services,
  aggregates: teamChatroom.aggregates,
  api: {
    async fetch(request) {
      if (
        request.method === 'POST' &&
        new URL(request.url).pathname === '/api/upload'
      ) {
        const { env } = await import('cloudflare:workers');
        return Effect.runPromise(
          attachments
            .upload(request)
            .pipe(Effect.provide(mediaLibraryStorage(env))),
        );
      }
      return (
        teamChatroom.api?.fetch(request) ?? new Response(null, { status: 404 })
      );
    },
  },
});

// oxlint-disable-next-line import/no-default-export -- The Workerd config alias supplies the example System.
export default makeConfig({ system });
