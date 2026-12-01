import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { localMediaLibraryStorage } from '@zerospin/media-library/local';
import { makeMediaLibrary, readUpload } from '@zerospin/media-library/server';
import * as Effect from 'effect/Effect';
import { expect, it } from 'vitest';

const library = makeMediaLibrary({
  bucketBinding: 'FILES',
  maxBytes: 64,
  acceptedContentTypes: ['text/plain'],
});
const source = { userId: 'alice', assetId: 'welcome' };

it('recovers an identical original upload and rejects conflicting bytes', async () => {
  const persistTo = await mkdtemp(join(tmpdir(), 'upload-'));
  const local = localMediaLibraryStorage({
    bucketName: 'files',
    bucketBinding: 'FILES',
    persistTo,
  });
  try {
    for (const content of ['welcome', 'welcome', 'conflict']) {
      const form = new FormData();
      form.set(
        'file',
        new File([content], 'sample.txt', { type: 'text/plain' }),
      );
      const file = await readUpload(
        new Request('https://example.test', { method: 'POST', body: form }),
        64,
      );
      const result = Effect.runPromise(
        library.storeOriginal(source, file).pipe(Effect.provide(local)),
      );
      if (content === 'conflict') {
        await expect(result).rejects.toThrow(/conflict/i);
      } else {
        expect(await result).toBe('welcome');
      }
    }
  } finally {
    await rm(persistTo, { recursive: true, force: true });
  }
});

it('bounds chunked multipart requests', async () => {
  const form = new FormData();
  form.set('file', new File([new Uint8Array(32768)], 'large.txt'));
  await expect(
    readUpload(
      new Request('https://example.test', { method: 'POST', body: form }),
      64,
    ),
  ).rejects.toMatchObject({ status: 413 });
});
