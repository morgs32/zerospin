import { runInDurableObject } from 'cloudflare:test';

export function releaseStorage(
  repo: DurableObjectStub,
  table: 'profile' | 'membership',
  outbox: 'aggregateVersionChainOutbox' | 'serviceVersionChainOutbox',
) {
  const capture = () =>
    runInDurableObject(repo, (_, { storage: { sql } }) => ({
      rows: sql.exec(`SELECT * FROM ${table} ORDER BY id`).toArray(),
      head: sql.exec('SELECT * FROM materializationHead').toArray(),
      changes: sql
        .exec(
          'SELECT * FROM resourceChangeIndex ORDER BY modelName, resourceId',
        )
        .toArray(),
      pending: sql.exec(`SELECT * FROM ${outbox}`).toArray(),
    }));
  return {
    capture,
    stall: () =>
      runInDurableObject(repo, (_, { storage: { sql } }) => {
        // The baseline is empty: only the second insert can see the first write.
        sql.exec(`CREATE TRIGGER reject_second_write BEFORE INSERT ON ${table}
        WHEN EXISTS (SELECT 1 FROM ${table})
        BEGIN SELECT RAISE(ABORT, 'UNIQUE constraint failed: ${table}.id'); END`);
      }),
    resume: () =>
      runInDurableObject(repo, (_, { storage: { sql } }) => {
        sql.exec('DROP TRIGGER reject_second_write');
      }),
  };
}
