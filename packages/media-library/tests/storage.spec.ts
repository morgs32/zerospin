import { mkdtempDisposable } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, describe, expect, it, vi } from '@effect/vitest';
import { localMediaLibraryStorage } from '@zerospin/media-library/local';
import {
  makeMediaLibrary,
  mediaLibraryStorage,
  readUpload,
  type MediaLibraryStorage,
} from '@zerospin/media-library/server';
import * as Effect from 'effect/Effect';
import * as Exit from 'effect/Exit';
import * as Layer from 'effect/Layer';

const types = ['text/plain', 'image/png', 'image/jpeg', 'image/webp'] as const;
const { maxBytes, storeOriginal, copyToTeam, deleteOriginal, teamFile } =
  makeMediaLibrary({
    bucketBinding: 'FILES',
    maxBytes: 12,
    acceptedContentTypes: types,
  });
const alice = { userId: 'alice', assetId: 'one' };
const red = { teamId: 'red', attachmentId: 'welcome' };
const maxAttachmentId = 'x'.repeat(1024 - 'teams/red/'.length);
const owns = async () => true;
const file = (data: BlobPart, type = 'text/plain') =>
  new File([data], 'sample', { type });
const local = Layer.unwrap(
  Effect.gen(function* () {
    const dir = yield* Effect.acquireDisposable(
      Effect.promise(() => mkdtempDisposable(join(tmpdir(), 'media-'))),
    );
    return localMediaLibraryStorage({
      bucketBinding: 'FILES',
      bucketName: 'files',
      persistTo: dir.path,
    });
  }),
);
const storageRuntime = Effect.map(
  Effect.context<MediaLibraryStorage>(),
  context => Effect.runPromiseWith(context),
);
const r2 = mediaLibraryStorage({
  R2_ENDPOINT: 'https://customer.r2.cloudflarestorage.com',
  R2_BUCKET: 'files',
  R2_ACCESS_KEY_ID: 'test-access',
  R2_SECRET_ACCESS_KEY: 'test-secret',
});

const operation = ({ method, url }: Request) => [method, new URL(url).pathname];
function stubR2(...replies: Response[]) {
  const requests: Request[] = [];
  vi.spyOn(globalThis, 'fetch').mockImplementation(async input => {
    requests.push(new Request(input));
    const response = replies.shift();
    if (!response) throw new Error('Unexpected R2 request');
    return response;
  });
  return requests;
}
afterEach(() => vi.restoreAllMocks());
const missing = () => new Response(null, { status: 404 });
const conflict = () => new Response(null, { status: 412 });
const original = () => new Response('Welcome');

function post(init: RequestInit & { duplex?: 'half' }) {
  return new Request('https://example.test', { method: 'POST', ...init });
}
function fields(...values: (string | File)[]) {
  const body = new FormData();
  for (const value of values) body.append('file', value);
  return { body };
}

describe('Original uploads', () => {
  const limit = 16 * 1024 + maxBytes;
  const headers = { 'content-type': 'multipart/form-data; boundary=part' };
  const tooBig = { status: 413, message: 'Upload body too large' };
  it('accepts the exact multipart limit and cancels on the next byte', async () => {
    const prefix =
      '--part\r\nContent-Disposition: form-data; name="file"; filename="x"\r\nX-Padding: ';
    const suffix = '\r\n\r\nhello\r\n--part--\r\n';
    const body = new TextEncoder().encode(
      prefix.padEnd(limit - suffix.length, 'a') + suffix,
    );
    const exact = post({
      headers: { ...headers, 'content-length': String(limit) },
      body,
    });
    expect(await (await readUpload(exact, maxBytes)).text()).toBe('hello');
    const cancel = vi.fn();
    const stream = new ReadableStream({
      start(controller) {
        controller.enqueue(body);
        controller.enqueue(Uint8Array.of(1));
      },
      cancel,
    });
    const request = post({ headers, body: stream, duplex: 'half' });
    await expect(readUpload(request, maxBytes)).rejects.toMatchObject(tooBig);
    expect(cancel).toHaveBeenCalledOnce();
  });

  it('refuses an oversized declaration before reading the body', async () => {
    const input = post(fields(file('x')));
    input.headers.set('Content-Length', String(limit + 1));
    await expect(readUpload(input, maxBytes)).rejects.toMatchObject(tooBig);
    expect(input.bodyUsed).toBe(false);
  });

  const wrongField = new FormData();
  wrongField.append('upload', file('one'));
  const oneFile = 'Expected one file field';
  const malformed = 'Malformed multipart upload';
  for (const [name, init, status, message] of [
    ['content type', { body: 'text' }, 415, 'Expected multipart/form-data'],
    ['missing body', { headers }, 400, 'Expected a file'],
    ['malformed body', { headers, body: 'x' }, 400, malformed],
    ['wrong field', { body: wrongField }, 400, oneFile],
    ['string', fields('text'), 400, oneFile],
    ['multiple files', fields(file('one'), file('two')), 400, oneFile],
  ] as const) {
    it(`rejects ${name}`, async () => {
      const result = readUpload(post(init), maxBytes);
      await expect(result).rejects.toMatchObject({ status, message });
    });
  }

  const conflictError = {
    value: { status: 409, message: 'Conflicting original file' },
  };
  it.effect('preserves a full-size original across retries and conflicts', () =>
    Effect.gen(function* () {
      const upload = yield* Effect.promise(() =>
        readUpload(post(fields(file('Welcome home'))), maxBytes),
      );
      expect(yield* storeOriginal(alice, upload)).toBe(alice.assetId);
      expect(yield* storeOriginal(alice, upload)).toBe(alice.assetId);
      const failed = yield* Effect.exit(storeOriginal(alice, file('changed')));
      expect(Exit.findErrorOption(failed)).toMatchObject(conflictError);
      expect(yield* copyToTeam(alice, red, owns)).toBe('ready');
      const reply = yield* teamFile(red);
      expect(yield* Effect.promise(() => reply.text())).toBe('Welcome home');
    }).pipe(Effect.provide(local)),
  );

  const mismatch = 'Bytes do not match the content type';
  const tooLarge = 'File exceeds the release size limit';
  for (const [name, input, status, message] of [
    ['oversize', file('x'.repeat(maxBytes + 1)), 413, tooLarge],
    ['HTML', file('a', 'text/html'), 415, 'Unsupported content type'],
    ['control byte', file('\x00'), 415, mismatch],
    ['invalid UTF-8', file(new Uint8Array([255])), 415, mismatch],
    ['fake PNG', file('a', 'image/png'), 415, mismatch],
    ['fake JPEG', file('a', 'image/jpeg'), 415, mismatch],
    ['bad RIFF', file('........WEBP', 'image/webp'), 415, mismatch],
    ['bad WebP', file('RIFF........', 'image/webp'), 415, mismatch],
  ] as const) {
    it.effect(`rejects ${name} before writing`, () =>
      Effect.gen(function* () {
        const requests = stubR2();
        const error = yield* Effect.exit(storeOriginal(alice, input));
        expect(Exit.findErrorOption(error)).toMatchObject({
          value: { status, message },
        });
        expect(requests).toEqual([]);
      }).pipe(Effect.provide(r2)),
    );
  }

  it.effect.each([
    { name: 'empty user', source: { ...alice, userId: '' } },
    { name: 'invalid asset', source: { ...alice, assetId: '\uD800' } },
  ])('rejects $name before reading or writing', ({ source }) =>
    Effect.gen(function* () {
      const requests = stubR2();
      const lookup = vi.fn(owns);
      const refusal = {
        value: { status: 400, message: 'Invalid original file identity' },
      };
      const upload = yield* Effect.exit(storeOriginal(source, file('valid')));
      expect(Exit.findErrorOption(upload)).toMatchObject(refusal);
      const removal = yield* Effect.exit(deleteOriginal(source));
      expect(Exit.findErrorOption(removal)).toMatchObject(refusal);
      expect(yield* copyToTeam(source, red, lookup)).toBe('failed');
      expect(lookup).not.toHaveBeenCalled();
      expect(requests).toEqual([]);
    }).pipe(Effect.provide(r2)),
  );

  const html = { headers: { 'content-type': 'text/html' } };
  it.effect.each([
    { name: 'missing original', existing: missing() },
    { name: 'changed type', existing: new Response('same', html) },
  ])('refuses an upload retry with $name', ({ existing }) =>
    Effect.gen(function* () {
      const requests = stubR2(conflict(), existing);
      const error = yield* Effect.exit(storeOriginal(alice, file('same')));
      expect(Exit.findErrorOption(error)).toMatchObject(conflictError);
      expect(requests.map(r => r.method)).toEqual(['PUT', 'GET']);
      expect(requests[0]?.headers.get('if-none-match')).toBe('*');
    }).pipe(Effect.provide(r2)),
  );
});

describe('Team copies', () => {
  it.effect('rechecks a concurrent copy at the key length limit', () =>
    Effect.gen(function* () {
      const destination = { ...red, attachmentId: maxAttachmentId };
      yield* storeOriginal(alice, file('Welcome'));
      const run = yield* storageRuntime;
      const retry = yield* copyToTeam(alice, destination, async () => {
        expect(await run(copyToTeam(alice, destination, owns))).toBe('ready');
        return true;
      });
      expect(retry).toBe('ready');
    }).pipe(Effect.provide(local)),
  );

  it.effect('finds a copy made during ownership lookup after deletion', () =>
    Effect.gen(function* () {
      yield* storeOriginal(alice, file('Welcome'));
      const run = yield* storageRuntime;
      const resumed = yield* copyToTeam(alice, red, async () => {
        expect(await run(copyToTeam(alice, red, owns))).toBe('ready');
        await run(deleteOriginal(alice));
        return true;
      });
      expect(resumed).toBe('ready');
      const lookup = vi.fn(owns);
      expect(yield* copyToTeam(alice, red, lookup)).toBe('ready');
      const bob = { ...alice, userId: 'bob' };
      expect(yield* copyToTeam(bob, red, lookup)).toBe('failed');
      expect(lookup).not.toHaveBeenCalled();
      const reply = yield* teamFile(red);
      expect(yield* Effect.promise(() => reply.text())).toBe('Welcome');
      const blue = { ...red, teamId: 'blue' };
      const other = { ...red, attachmentId: 'other' };
      expect((yield* teamFile(blue)).status).toBe(404);
      expect((yield* teamFile(other)).status).toBe(404);
    }).pipe(Effect.provide(local)),
  );

  it.effect.each([
    { name: 'parent segment', changed: { teamId: '..' } },
    { name: 'dot segment', changed: { attachmentId: '.' } },
    { name: 'long key', changed: { attachmentId: maxAttachmentId + 'x' } },
  ])('rejects $name before lookup', ({ changed }) =>
    Effect.gen(function* () {
      const destination = { ...red, ...changed };
      const lookup = vi.fn(owns);
      const requests = stubR2();
      expect(yield* copyToTeam(alice, destination, lookup)).toBe('failed');
      const reply = yield* teamFile(destination);
      expect(reply).toMatchObject({ status: 404, body: null });
      expect(lookup).not.toHaveBeenCalled();
      expect(requests).toEqual([]);
    }).pipe(Effect.provide(r2)),
  );

  it.effect('does not read or copy an unowned original', () =>
    Effect.gen(function* () {
      const requests = stubR2(missing(), missing());
      expect(yield* copyToTeam(alice, red, async () => false)).toBe('failed');
      const head = ['HEAD', '/files/teams/red/welcome'];
      expect(requests.map(operation)).toEqual([head, head]);
    }).pipe(Effect.provide(r2)),
  );

  it.effect('signs the conditional R2 copy, source and bytes', () =>
    Effect.gen(function* () {
      const requests = stubR2(missing(), original(), new Response());
      expect(yield* copyToTeam(alice, red, owns)).toBe('ready');
      expect(requests.map(operation)).toEqual([
        ['HEAD', '/files/teams/red/welcome'],
        ['GET', '/files/originals/alice/one'],
        ['PUT', '/files/teams/red/welcome'],
      ]);
      const write = requests[2];
      if (!write) expect.fail('Missing signed PUT');
      const { headers } = write;
      expect(headers.get('if-none-match')).toBe('*');
      expect(headers.get('x-amz-meta-source')).toBe('originals/alice/one');
      expect(headers.get('authorization')).toMatch(
        /AWS4-HMAC-SHA256 Credential=test-access\/.+\/auto\/s3\/aws4_request, SignedHeaders=[^,]*if-none-match[^,]*x-amz-meta-source/,
      );
      expect(yield* Effect.promise(() => write.text())).toBe('Welcome');
    }).pipe(Effect.provide(r2)),
  );

  it.effect.each([
    { winner: 'originals/alice/one', result: 'ready' },
    { winner: 'originals/bob/one', result: 'failed' },
    { winner: 'originals/alice/two', result: 'failed' },
    { winner: '', result: 'failed' },
  ])('rechecks "$winner" on conflict', ({ winner, result }) =>
    Effect.gen(function* () {
      const stored = new Response(null, {
        headers: { 'x-amz-meta-source': winner },
      });
      const requests = stubR2(missing(), original(), conflict(), stored);
      expect(yield* copyToTeam(alice, red, owns)).toBe(result);
      const methods = requests.map(r => r.method);
      expect(methods).toEqual(['HEAD', 'GET', 'PUT', 'HEAD']);
    }).pipe(Effect.provide(r2)),
  );

  it.effect('reports an unobservable conditional winner', () =>
    Effect.gen(function* () {
      stubR2(missing(), original(), conflict(), missing());
      const failed = yield* Effect.exit(copyToTeam(alice, red, owns));
      const message = 'Conditional Team copy has no observable destination';
      expect(Exit.findErrorOption(failed)).toMatchObject({
        value: { message },
      });
    }).pipe(Effect.provide(r2)),
  );
});
