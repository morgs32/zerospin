import * as Schema from 'effect/Schema';

import { readDiscoveryValue } from '../Node/makeDiscoveryTransaction.ts';

export const retirementChannel = 'zerospin:aggregate-node-retired';
export const AggregateStorageKey = Schema.String.check(
  Schema.isPattern(/^[0-9a-f]{64}$/u),
);
const Retirement = Schema.Struct({
  keys: Schema.Array(AggregateStorageKey),
  generation: Schema.Int,
});

export function aggregateJournalKey(key: string, generation: number) {
  return `${key}.${generation}`;
}

/** Delayed messages must never retire a newly opened Node with the same identity. */
export function subscribeToAggregateRetirement(
  retire: (notice: typeof Retirement.Type) => void,
) {
  const channel = new BroadcastChannel(retirementChannel);
  channel.onmessage = ({ data }) => {
    const parsed = Schema.decodeUnknownOption(Retirement)(data);
    if (parsed._tag === 'Some') retire(parsed.value);
  };
  return () => channel.close();
}

export const retiredJournalKey = (key: string) => 'aggregate-journal:' + key;

function aggregateJournals() {
  const entries = new Map<string, { name: string; generation: number }[]>();
  try {
    const storage = globalThis.localStorage;
    for (let index = 0; index < storage.length; index++) {
      const name = storage.key(index);
      const match = name?.match(/^aggregate:([0-9a-f]{64})\.(\d+):/u);
      if (!name || !match?.[1]) continue;
      const key = match[1];
      const journals = entries.get(key) ?? [];
      journals.push({ name, generation: Number(match[2]) });
      entries.set(key, journals);
    }
  } catch {
    // A blocked localStorage read cannot prevent Node retirement.
  }
  return entries;
}

function removeThrough(
  entries: readonly { name: string; generation: number }[],
  generation: number,
) {
  try {
    for (const entry of entries) {
      if (entry.generation <= generation) {
        globalThis.localStorage.removeItem(entry.name);
      }
    }
  } catch {
    // The durable watermark allows a later Window to finish.
  }
}

/** The last Window may already have gone when the SharedWorker observed denial. */
export async function clearRetiredAggregateJournals(tx: IDBTransaction) {
  await Promise.all(
    [...aggregateJournals()].map(async ([key, entries]) => {
      const generation = await readDiscoveryValue(
        tx.objectStore('user'),
        retiredJournalKey(key),
      );
      if (typeof generation === 'number') removeThrough(entries, generation);
    }),
  );
}

/** A late notice cannot reach a later generation. */
export function clearAggregateJournals({
  keys,
  generation,
}: typeof Retirement.Type) {
  const journals = aggregateJournals();
  for (const key of keys) removeThrough(journals.get(key) ?? [], generation);
}
