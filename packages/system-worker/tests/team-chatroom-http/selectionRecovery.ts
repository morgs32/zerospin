import { evictDurableObject, runInDurableObject } from 'cloudflare:test';
import { env } from 'cloudflare:workers';
import { expect, vi } from 'vitest';

export { initializeSelectionSystem, rows } from './selectionInspection.ts';

export const deferredAlarm = Date.UTC(2100, 0);

// Keep the real alarm across eviction. A missing alarm still fails runDurableObjectAlarm.
export async function deferAlarms(source: DurableObjectStub) {
  return runInDurableObject(source, (_, { storage }) => {
    const setAlarm = storage.setAlarm.bind(storage);
    vi.spyOn(storage, 'setAlarm').mockImplementation(() =>
      setAlarm(deferredAlarm),
    );
    return storage.getAlarm();
  });
}

export async function evictArmedSource(source: DurableObjectStub) {
  const before = await runInDurableObject(source, (_, { storage }) =>
    storage.getAlarm(),
  );
  await evictDurableObject(source);
  return { before, after: await deferAlarms(source) };
}

export async function recordedReply(key: string) {
  const record = await env.BUCKET.get(key);
  if (!record) expect.fail('Missing selection admission reply for ' + key);
  return record.json();
}
