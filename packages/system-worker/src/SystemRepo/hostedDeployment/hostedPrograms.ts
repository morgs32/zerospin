type IStorage = DurableObjectStorage['kv'];
type IManifestEntry = { buildSha256: string };
type IProgram = { chunks: number; savedAt: number };
const manifests = 'hosted-program-metadata:';
const chunkKey = (hash: string, index: number) =>
  'hosted-program:' + hash + ':' + index;

export function hasHostedProgram(storage: IStorage, hash: string) {
  return storage.get(manifests + hash) !== undefined;
}

export function readHostedProgram(storage: IStorage, hash: string) {
  const metadata = storage.get<IProgram>(manifests + hash);
  if (!metadata) throw new Error('hosted-program-missing');
  return Array.from(
    { length: metadata.chunks },
    (_, i) => storage.get<string>(chunkKey(hash, i))!,
  ).join('');
}

/** Validate the bytes before entering the caller's synchronous storage transaction. */
export async function prepareHostedProgram(
  storage: IStorage,
  hash: string,
  javascript: string,
) {
  if (hasHostedProgram(storage, hash)) return;
  const bytes = new TextEncoder().encode(javascript);
  const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', bytes));
  if (
    Array.from(digest, byte => byte.toString(16).padStart(2, '0')).join('') !==
    hash
  ) {
    throw new Error('hosted-program-digest-mismatch');
  }
  return () => {
    // Each stored string is below the value limit even with four-byte UTF-8 text.
    const chunkSize = 24_000;
    const chunks = Math.ceil(javascript.length / chunkSize);
    for (let i = 0; i < chunks; i++) {
      storage.put(
        chunkKey(hash, i),
        javascript.slice(i * chunkSize, (i + 1) * chunkSize),
      );
    }
    storage.put<IProgram>(manifests + hash, { chunks, savedAt: Date.now() });
  };
}

/** Retain the serving and pending programs. A preparation racing a terminal decision rechecks its archive at begin. */
export function pruneHostedPrograms(
  storage: IStorage,
  retained: readonly IManifestEntry[],
  before = Infinity,
) {
  const keep = new Set(retained.map(module => module.buildSha256));
  for (const [key, metadata] of storage.list<IProgram>({ prefix: manifests })) {
    const hash = key.slice(manifests.length);
    if (keep.has(hash) || metadata.savedAt >= before) continue;
    for (let i = 0; i < metadata.chunks; i++) storage.delete(chunkKey(hash, i));
    storage.delete(key);
  }
}
