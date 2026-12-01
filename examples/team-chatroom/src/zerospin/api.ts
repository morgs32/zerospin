import { createRouter } from '@remix-run/fetch-router';
import { mediaLibraryStorage } from '@zerospin/media-library/server';
import { getAggregateApi } from '@zerospin/sdk/server';
import * as Effect from 'effect/Effect';

import { routes } from '../routes.ts';

import { attachmentsV1 } from './modules/attachmentsV1.ts';
import { teamV1 as teamReleaseV1 } from './teamV1.ts';
import { verifyClerkSession } from './verifyClerkSession.ts';

export const api = createRouter();
const headers = { 'Cache-Control': 'private, no-store' };
api.map(routes, {
  actions: {
    async teamAttachment({ request, params }) {
      try {
        if (!params.assetId || params.assetId.includes('/'))
          return new Response(null, { status: 404, headers });
        const userId = await verifyClerkSession(request);
        if (!userId) return new Response(null, { status: 401, headers });
        const team = await getAggregateApi(teamReleaseV1, params.teamId);
        const { result } = await team.queries.findMemberAttachment({
          userId,
          assetId: params.assetId,
        });
        if (result._tag === 'Failure')
          return new Response(null, { status: 404, headers });
        const { env } = await import('cloudflare:workers');
        return await Effect.runPromise(
          attachmentsV1
            .file(result.success.assetId)
            .pipe(Effect.provide(mediaLibraryStorage(env))),
        );
      } catch (error) {
        console.error('Team attachment request failed', error);
        return new Response(null, { status: 500, headers });
      }
    },
  },
});
