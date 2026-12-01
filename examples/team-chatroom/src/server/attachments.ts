import { SecretKey } from '@zerospin/core/services/SecretKey';
import { ZerospinApiUrl } from '@zerospin/core/services/ZerospinApiUrl';
import { getSystemApi } from '@zerospin/core/utils/getSystemApi/getSystemApi';
import * as mediaLibrary from '@zerospin/media-library/server';
import { createServerClient } from '@zerospin/sdk/server';
import * as Effect from 'effect/Effect';
import * as Layer from 'effect/Layer';
import * as Redacted from 'effect/Redacted';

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
    const instance = createServerClient({
      url: config.ZEROSPIN_SYSTEM_URL,
      secretKey: config.ZEROSPIN_SECRET_KEY,
    });
    const team = await instance.getAggregateApi(teamV1, params.teamId);
    const { result } = await team.findMemberAttachment({
      userId,
      assetId: params.assetId,
    });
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
        const api = yield* getSystemApi();
        const outcome = yield* api.executeSystemAggregateCommand(userV1, {
          aggregateId: userId,
          contractName: 'registerAsset',
          payload: { assetId },
        });
        if (outcome.result._tag === 'Failure') {
          return yield* Effect.fail(outcome.result.failure);
        }
      }).pipe(
        Effect.provide(
          Layer.mergeAll(
            env.storage,
            Layer.succeed(SecretKey, Redacted.make(config.ZEROSPIN_SECRET_KEY)),
            Layer.succeed(ZerospinApiUrl, config.ZEROSPIN_SYSTEM_URL),
          ),
        ),
      ),
    );
    return Response.json({ assetId }, { status: 201, headers });
  } catch (error) {
    if (error instanceof mediaLibrary.MediaInputError) {
      return new Response(error.message, { status: error.status, headers });
    }
    return new Response(null, { status: 500, headers });
  }
}
