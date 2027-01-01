/** Mirror SyncKvStorage serialization for disposable publisher tests. */
export function makeSelectionKv(): SyncKvStorage {
  const entries = new Map<string, string>();
  return {
    get(key) {
      const encoded = entries.get(key);
      return encoded === undefined ? undefined : JSON.parse(encoded);
    },
    put(key, value) {
      entries.set(key, JSON.stringify(value));
    },
    delete: key => entries.delete(key),
    *list<T>({ prefix = '' }: SyncKvListOptions = {}): Generator<[string, T]> {
      for (const [key, value] of entries) {
        if (key.startsWith(prefix)) yield [key, JSON.parse(value)];
      }
    },
  };
}
