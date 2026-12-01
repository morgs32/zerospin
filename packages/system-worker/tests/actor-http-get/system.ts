import { makeConfig } from '@zerospin/core/system/make/makeConfig';
import { makeSystem } from '@zerospin/core/system/make/makeSystem/makeSystem';
import { mediaLibraryStorage } from '@zerospin/media-library/server';
import * as Effect from 'effect/Effect';

// oxlint-disable-next-line eslint/no-restricted-imports -- Run the actual Team Chat System in this Workerd fixture.
import { system as teamChat } from '../../../../examples/team-chat/src/zerospin/system.ts';

export const teamV1 = teamChat.aggregates.team.releases[1];
const attachments = teamChat.services.attachments.releases[1];

export const system = makeSystem({
  name: teamChat.name,
  services: teamChat.services,
  aggregates: teamChat.aggregates,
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
        teamChat.api?.fetch(request) ?? new Response(null, { status: 404 })
      );
    },
  },
});

// oxlint-disable-next-line import/no-default-export -- The Workerd config alias supplies the example System.
export default makeConfig({ system });
