import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { defineMediaLibrary } from '@zerospin/media-library/browser';
import { localMediaLibraryStorage } from '@zerospin/media-library/local';
import { makeMediaLibraryV1 } from '@zerospin/media-library/server';
import * as Effect from 'effect/Effect';
import * as Schema from 'effect/Schema';
import { expect, it } from 'vitest';

const attachments = makeMediaLibraryV1(
  defineMediaLibrary({ name: 'attachments' }),
  {
    bucketBinding: 'FILES',
    maxBytes: 64,
    acceptedContentTypes: ['text/plain'],
  },
);

it('reopens the fixture bucket and preserves the original bytes across retries', async () => {
  const persistTo = await mkdtemp(join(tmpdir(), 'media-library-'));
  const local = localMediaLibraryStorage({
    bucketBinding: 'FILES',
    bucketName: 'test-files',
    persistTo,
  });
  const assetId = 'team.txt';
  const file = new File(['Team Red'], assetId, { type: 'text/plain' });
  try {
    expect(
      await Effect.runPromise(
        attachments.store({ file, assetId }).pipe(Effect.provide(local)),
      ),
    ).toBe(assetId);
    await Effect.runPromise(
      Effect.gen(function* () {
        expect(yield* attachments.store({ file, assetId })).toBe(assetId);
        const conflicting = new File(['Team Blue'], assetId, {
          type: file.type,
        });
        const conflict = yield* Effect.flip(
          attachments.store({ file: conflicting, assetId }),
        );
        expect(conflict.message).toMatch(/conflict/i);
        const response = yield* attachments.file(assetId);
        expect(response.headers.get('Content-Type')).toBe('text/plain');
        expect(yield* Effect.promise(() => response.text())).toBe('Team Red');
      }).pipe(Effect.provide(local)),
    );
  } finally {
    await rm(persistTo, { recursive: true, force: true });
  }
});

it('stores a multipart file with release validation and bounds a chunked request', async () => {
  const persistTo = await mkdtemp(join(tmpdir(), 'media-library-'));
  const local = localMediaLibraryStorage({
    bucketBinding: 'FILES',
    bucketName: 'multipart',
    persistTo,
  });
  try {
    await Effect.runPromise(
      Effect.gen(function* () {
        const form = new FormData();
        form.set(
          'file',
          new File(['Hello Team'], 'hello.txt', { type: 'text/plain' }),
        );
        const url = 'https://team.example/files';
        const uploaded = yield* attachments.upload(
          new Request(url, { method: 'POST', body: form }),
        );
        expect(uploaded.status).toBe(201);
        const { assetId } = Schema.decodeUnknownSync(
          Schema.Struct({ assetId: Schema.String }),
        )(yield* Effect.promise(() => uploaded.json()));
        const read = yield* attachments.file(assetId);
        expect(yield* Effect.promise(() => read.text())).toBe('Hello Team');

        form.set(
          'file',
          new File([new Uint8Array([0xff])], 'invalid.txt', {
            type: 'text/plain',
          }),
        );
        expect(
          (yield* attachments.upload(
            new Request(url, { method: 'POST', body: form }),
          )).status,
        ).toBe(415);
        form.set(
          'file',
          new File([new Uint8Array(256 * 1024)], 'large.txt', {
            type: 'text/plain',
          }),
        );
        expect(
          (yield* attachments.upload(
            new Request(url, { method: 'POST', body: form }),
          )).status,
        ).toBe(413);
      }).pipe(Effect.provide(local)),
    );
  } finally {
    await rm(persistTo, { recursive: true, force: true });
  }
});
