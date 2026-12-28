/** Compare schema, migration ledger and KV state, including writes that leave identical rows. */
export function readRepoStorage(storage: DurableObjectStorage) {
  const { sql, kv } = storage;
  return {
    schema: sql.exec('SELECT sql FROM sqlite_schema ORDER BY name').toArray(),
    migrations: sql.exec('SELECT * FROM applied_migrations').toArray(),
    changes: sql.exec('SELECT total_changes()').one(),
    markers: Array.from(kv.list()),
  };
}
