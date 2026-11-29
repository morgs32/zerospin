import { makeAggregateSessionLock } from '@zerospin/core/aggregateSession/make/makeAggregateSessionLock';
import { makeQueryDbVersion } from '@zerospin/core/models/make/makeQueryDbVersion';
import { SecretKey } from '@zerospin/core/services/SecretKey';
import { ZerospinApiUrl } from '@zerospin/core/services/ZerospinApiUrl';
import { getSystemApi } from '@zerospin/core/utils/getSystemApi/getSystemApi';
import * as Effect from 'effect/Effect';
import * as Redacted from 'effect/Redacted';
import * as Schema from 'effect/Schema';

import { attachmentsV1 } from './attachmentsV1.ts';
import { teamSession } from './session.ts';
import { teamV2 } from './teamV2.ts';

const mediaDb = makeQueryDbVersion({ models: attachmentsV1.models });
const lock = makeAggregateSessionLock(teamSession);
const noStore = { 'Cache-Control': 'no-store' };

export async function teamHttp(
  request: Request,
  apiUrl: string,
  secret: string,
  publishableKey: string,
) {
  const url = new URL(request.url);
  const username = decodeURIComponent(
    (request.headers.get('Cookie') ?? '')
      .split('; ')
      .find(part => part.startsWith('team-chat-name='))
      ?.slice('team-chat-name='.length) ?? '',
  );
  if (!username) return new Response(null, { status: 401, headers: noStore });
  if (url.pathname.startsWith('/zerospin/actor/') && request.method === 'GET') {
    return fetch(new URL(url.pathname, apiUrl), {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Zerospin-Publishable-Key': publishableKey,
      },
      body: JSON.stringify({
        credentials: { username },
        aggregateSessionLock: lock,
      }),
    });
  }
  const match = /^\/teams\/(red|green|blue)\/attachments$/.exec(url.pathname);
  if (!match || request.method !== 'POST') {
    return new Response(null, { status: 404 });
  }
  if (request.headers.get('Origin') !== url.origin) {
    return new Response(null, { status: 403 });
  }
  const form = await request.formData();
  const text = String(form.get('text') ?? '').trim();
  const file = form.get('file');
  const aggregateId = match[1]!;
  const onlyMe = form.get('visibility') === 'only-me';
  const api = await Effect.runPromise(
    getSystemApi().pipe(
      Effect.provideService(ZerospinApiUrl, apiUrl),
      Effect.provideService(SecretKey, Redacted.make(secret)),
    ),
  );
  let contentType: string;
  let assetId: `ast_${string}`;
  if (file instanceof File && file.size) {
    contentType = file.type;
    const stored = await fetch(
      new URL(
        '/zerospin/media-upload/' +
          attachmentsV1.name +
          '/' +
          attachmentsV1.version,
        apiUrl,
      ),
      {
        method: 'PUT',
        headers: {
          Authorization: 'Bearer ' + secret,
          'Content-Type': file.type,
        },
        body: file,
      },
    );
    if (!stored.ok) {
      return new Response('Attachment upload failed.', {
        status: stored.status,
      });
    }
    const { objectKey } = Schema.decodeUnknownSync(
      Schema.Struct({ objectKey: Schema.NonEmptyString }),
    )(await stored.json());
    assetId = `ast_${crypto.randomUUID()}`;
    const ready = await Effect.runPromise(
      api.executeServiceCommand(attachmentsV1, {
        contractName: 'registerAsset',
        payload: {
          id: assetId,
          objectKey,
          contentType: file.type,
          uploader: username,
        },
      }),
    );
    if (ready.result._tag === 'Failure') {
      return new Response(null, { status: 503 });
    }
  } else {
    const existing = form.get('assetId');
    if (typeof existing !== 'string' || !existing.startsWith('ast_')) {
      return new Response(null, { status: 400 });
    }
    assetId = `ast_${existing.slice(4)}`;
    const asset = await Effect.runPromise(
      api.executeServiceQuery({
        serviceName: attachmentsV1.name,
        serviceVersion: attachmentsV1.version,
        query: mediaDb.query.asset.findFirst({
          where: { id: { eq: assetId } },
        }),
      }),
    );
    if (!asset?.ready || asset.uploader !== username) {
      return new Response(null, { status: 404 });
    }
    contentType = asset.contentType;
  }
  const posted = await Effect.runPromise(
    api.executeAggregateCommand(teamV2, {
      aggregateId,
      contractName: 'postAttachment',
      payload: { assetId, contentType, author: username, text, onlyMe },
    }),
  );
  return new Response(null, {
    status: posted.result._tag === 'Success' ? 201 : 503,
    headers: noStore,
  });
}
