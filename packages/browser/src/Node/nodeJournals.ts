import { mapParseError } from '@zerospin/error';
import * as Effect from 'effect/Effect';
import * as Schema from 'effect/Schema';

import { readDiscoveryValue } from './makeDiscoveryTransaction.ts';

export const NodeStorageKey = Schema.String.check(
  Schema.isPattern(/^[0-9a-f]{64}$/u),
);
export const NodeGeneration = Schema.Int.check(
  Schema.isGreaterThanOrEqualTo(0),
);
export async function readNodeGeneration(tx: IDBTransaction, key: string) {
  const value = await readDiscoveryValue(tx.objectStore('user'), key);
  if (value === undefined) return;
  return Effect.runSync(
    Schema.decodeUnknownEffect(NodeGeneration)(value).pipe(
      mapParseError({
        code: 'node-discovery-incomplete',
        prefix: 'Invalid Node generation',
      }),
    ),
  );
}

const Retirement = Schema.Struct({
  keys: Schema.Array(NodeStorageKey),
  generation: NodeGeneration,
});

export const aggregateJournals = makeNodeJournals(
  'aggregate',
  (key, generation) => `${key}.${generation}`,
);
// A Service's initial tab journal is addressed directly by its Session key.
export const serviceJournals = makeNodeJournals('service', (key, generation) =>
  generation === 0 ? key : `${key}.${generation}`,
);

function makeNodeJournals(
  prefix: string,
  journalKey: (key: string, generation: number) => string,
) {
  const retirementChannel = 'zerospin:' + prefix + '-node-retired';
  const retiredJournalKey = (key: string) => prefix + '-journal:' + key;

  /** Delayed messages must never retire a newly opened Node with the same identity. */
  function subscribe(retire: (notice: typeof Retirement.Type) => void) {
    const channel = new BroadcastChannel(retirementChannel);
    channel.onmessage = ({ data }) => {
      const parsed = Schema.decodeUnknownOption(Retirement)(data);
      if (parsed._tag === 'Some') retire(parsed.value);
    };
    return () => channel.close();
  }

  function readJournals() {
    const entries = new Map<string, { name: string; generation: number }[]>();
    try {
      const storage = globalThis.localStorage;
      for (let index = 0; index < storage.length; index++) {
        const name = storage.key(index);
        if (!name?.startsWith(prefix + ':')) continue;
        const match = name.match(/^[a-z]+:([0-9a-f]{64})(?:\.(\d+))?:/u);
        if (!name || !match?.[1]) continue;
        const key = match[1];
        const journals = entries.get(key) ?? [];
        journals.push({ name, generation: Number(match[2] ?? 0) });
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
  async function clearRetired(tx: IDBTransaction) {
    await Promise.all(
      [...readJournals()].map(async ([key, entries]) => {
        const generation = await readNodeGeneration(tx, retiredJournalKey(key));
        if (typeof generation === 'number') removeThrough(entries, generation);
      }),
    );
  }

  /** A late notice cannot reach a later generation. */
  function clear({ keys, generation }: typeof Retirement.Type) {
    const journals = readJournals();
    for (const key of keys) removeThrough(journals.get(key) ?? [], generation);
  }

  return {
    retirementChannel,
    retiredJournalKey,
    journalKey,
    subscribe,
    clearRetired,
    clear,
  };
}
