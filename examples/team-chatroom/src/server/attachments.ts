import * as mediaLibrary from '@zerospin/media-library/server';
import { makeSystemApi } from '@zerospin/sdk/server';
import * as Effect from 'effect/Effect';
import type * as Layer from 'effect/Layer';

import { attachments } from '../zerospin/modules/attachments.ts';
import { teamV1 } from '../zerospin/teamV1.ts';
import { userV1 } from '../zerospin/userV1.ts';
import { verifyClerkSession } from '../zerospin/verifyClerkSession.ts';

import { instanceSettings } from './instance.ts';

interface IAttachmentEnvironment {
  bindings: object;
  storage: Layer.Layer<mediaLibrary.MediaLibraryStorage, unknown>;
}
const headers = { 'Cache-Control': 'private, no-store' };

export async function getTeamAttachment(
  request: Request,
  params: { teamId: string; assetId: string },
  env: IAttachmentEnvironment,
) {
  try {
    const userId = await verifyClerkSession(request, env.bindings);
    if (!userId) return new Response(null, { status: 401, headers });
    const config = instanceSettings(env.bindings);
    const instance = makeSystemApi({
      url: config.ZEROSPIN_SYSTEM_URL,
      secretKey: config.ZEROSPIN_SECRET_KEY,
    });
    const team = instance.getAggregateApi(teamV1, params.teamId);
    const result = await Effect.runPromise(
      team.queries.findMemberAttachment({
        userId,
        assetId: params.assetId,
      }),
    );
    if (result._tag === 'Failure') {
      return new Response(null, { status: 404, headers });
    }
    return await Effect.runPromise(
      attachments
        .teamFile({
          teamId: params.teamId,
          attachmentId: result.success.assetId,
        })
        .pipe(Effect.provide(env.storage)),
    );
  } catch {
    return new Response(null, { status: 500, headers });
  }
}

export async function uploadPersonalAsset(
  request: Request,
  env: IAttachmentEnvironment,
) {
  try {
    const userId = await verifyClerkSession(request, env.bindings);
    if (!userId) return new Response(null, { status: 401, headers });
    const assetId = request.headers.get('Idempotency-Key');
    if (
      !assetId ||
      assetId.length > 128 ||
      !/^[A-Za-z0-9_-][A-Za-z0-9._-]*$/u.test(assetId)
    ) {
      return new Response('Provide a valid asset ID in Idempotency-Key', {
        status: 400,
        headers,
      });
    }
    const file = await mediaLibrary.readUpload(request, attachments.maxBytes);
    const config = instanceSettings(env.bindings);
    await Effect.runPromise(
      Effect.gen(function* () {
        yield* attachments.storeOriginal({ userId, assetId }, file);
        const api = makeSystemApi({
          url: config.ZEROSPIN_SYSTEM_URL,
          secretKey: config.ZEROSPIN_SECRET_KEY,
        });
        const user = api.getAggregateApi(userV1, userId);
        const outcome = yield* user.actors.system().registerAsset({ assetId });
        if (outcome.result._tag === 'Failure') {
          return yield* Effect.fail(outcome.result.failure);
        }
      }).pipe(Effect.provide(env.storage)),
    );
    return Response.json({ assetId }, { status: 201, headers });
  } catch (error) {
    if (error instanceof mediaLibrary.MediaInputError) {
      return new Response(error.message, { status: error.status, headers });
    }
    return new Response(null, { status: 500, headers });
  }
}
