import * as Schema from 'effect/Schema';

export const grantRetirementChannel = 'zerospin:aggregate-grant-retired';
const retiredKeys = Schema.decodeUnknownOption(
  Schema.Array(Schema.String.check(Schema.isPattern(/^[0-9a-f]{64}$/u))),
);

/** A different worker or release can learn of a removal before this one. */
export function subscribeToGrantRetirement(
  retire: (keys: readonly string[]) => void,
) {
  const channel = new BroadcastChannel(grantRetirementChannel);
  channel.onmessage = ({ data }) => {
    const parsed = retiredKeys(data);
    if (parsed._tag === 'Some') retire(parsed.value);
  };
  return () => channel.close();
}

/** Original commands live in Window storage, separate from the SharedWorker's Node. */
export function clearAggregateJournals(keys: readonly string[]) {
  const prefixes = keys.map(key => `aggregate:${encodeURIComponent(key)}:`);
  const storage = globalThis.localStorage;
  if (!storage) return;
  for (let index = storage.length - 1; index >= 0; index--) {
    const key = storage.key(index);
    if (key && prefixes.some(prefix => key.startsWith(prefix))) {
      storage.removeItem(key);
    }
  }
}
