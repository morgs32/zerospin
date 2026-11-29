import type { IMediaLibraryFile } from '@zerospin/core/actorHttp/actorGet';
import type { IDb } from '@zerospin/core/drizzle/types';
import { makeQueryDbVersion } from '@zerospin/core/models/make/makeQueryDbVersion';
import { executeQuerySelection } from '@zerospin/core/models/reads/executeQuerySelection';
import type { IServiceDefinition } from '@zerospin/core/service/defineService';
import { makeServiceRelease } from '@zerospin/core/service/make/makeServiceRelease';
import type { IMediaLibraryBucket } from '@zerospin/core/service/types';
import * as sdk from '@zerospin/sdk/browser';
import * as Effect from 'effect/Effect';

const assetDefinition = sdk.defineModel({ name: 'asset', abbreviation: 'ast' });
const asset = sdk.makeModelVersion(assetDefinition, {
  version: 1,
  attributes: {
    objectKey: sdk.primitives.text({ unique: true }),
    contentType: sdk.primitives.text(),
    uploader: sdk.primitives.text(),
    ready: sdk.primitives.boolean(),
  },
  indexes: [],
});
const registerAsset = sdk.makeServiceContractRelease(
  sdk.defineServiceContract('registerAsset'),
  {
    version: 1,
    payload: {
      id: sdk.modelId({ model: assetDefinition }),
      objectKey: sdk.primitives.text(),
      contentType: sdk.primitives.text(),
      uploader: sdk.primitives.text(),
    },
    models: { asset: { model: asset, fields: [] } },
    operations: { create: asset.operations.create },
    program: ({ payload: { id, ...attributes }, operations }) =>
      operations.create({
        resourceId: id,
        attributes: { ...attributes, ready: true },
      }),
  },
);
export function makeMediaLibraryV1<const NAME extends string>(
  definition: IServiceDefinition<NAME>,
  config: {
    bucketBinding: string;
    maxBytes: number;
    acceptedContentTypes: readonly string[];
  },
) {
  const release = makeServiceRelease(definition, {
    version: 1,
    models: { asset },
    actors: {},
    system: { registerAsset },
  });
  const queries = makeQueryDbVersion({ models: { asset } });
  return Object.assign(release, {
    file(assetId: string): IMediaLibraryFile {
      return {
        kind: 'mediaLibraryFile',
        serviceName: release.name,
        serviceVersion: release.version,
        assetId,
      };
    },
    mediaLibrary: {
      ...config,
      async serveFile(db: IDb, bucket: IMediaLibraryBucket, assetId: string) {
        if (!assetId.startsWith('ast_')) {
          return new Response(null, { status: 404 });
        }
        const id = sdk.prefixId(asset, assetId.slice(4));
        const stored = await Effect.runPromise(
          executeQuerySelection({
            db,
            models: release.models,
            selection: queries.query.asset.findFirst({
              where: { id: { eq: id } },
            }),
          }),
        );
        if (!stored?.ready) {
          return new Response(null, {
            status: 404,
            headers: { 'Cache-Control': 'no-store' },
          });
        }
        const object = await bucket.get(stored.objectKey);
        if (!object) {
          console.error('Ready attachment missing from R2', {
            assetId,
            objectKey: stored.objectKey,
          });
          return new Response(null, {
            status: 500,
            headers: { 'Cache-Control': 'no-store' },
          });
        }
        return new Response(object.body, {
          headers: {
            'Content-Type': stored.contentType,
            'Cache-Control': 'private, no-store',
            'X-Content-Type-Options': 'nosniff',
            'Content-Security-Policy': "default-src 'none'; sandbox",
          },
        });
      },
      async putFile(
        bucket: IMediaLibraryBucket,
        key: string,
        bytes: ArrayBuffer,
        contentType: string,
      ) {
        if (!bytes.byteLength || bytes.byteLength > config.maxBytes) {
          return new Response(null, { status: 413 });
        }
        if (!config.acceptedContentTypes.includes(contentType)) {
          return new Response(null, { status: 415 });
        }
        const signature = Array.from(
          new Uint8Array(bytes, 0, Math.min(bytes.byteLength, 12)),
          byte => byte.toString(16).padStart(2, '0'),
        ).join('');
        if (
          (contentType === 'image/png' &&
            !signature.startsWith('89504e470d0a1a0a')) ||
          (contentType === 'image/jpeg' && !signature.startsWith('ffd8ff')) ||
          (contentType === 'image/webp' &&
            !(
              signature.startsWith('52494646') && signature.endsWith('57454250')
            ))
        ) {
          return new Response(null, { status: 415 });
        }
        await bucket.put(key, bytes, { httpMetadata: { contentType } });
        return new Response(null, { status: 201 });
      },
    },
  });
}
