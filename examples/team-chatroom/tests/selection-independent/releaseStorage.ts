import { runInDurableObject } from 'cloudflare:test';
import { vi } from 'vitest';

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

/** Hold a materialization commit without changing the schema checked on eviction. */
export function holdMaterialization(
  repo: DurableObjectStub,
  isHeld: (index: number) => boolean,
) {
  return runInDurableObject(repo, (_, { storage: { sql } }) => {
    const exec = sql.exec.bind(sql);
    vi.spyOn(sql, 'exec').mockImplementation((statement, ...bindings) => {
      if (statement.startsWith('insert into "materializationHead"')) {
        const index = bindings[1];
        if (typeof index === 'number' && isHeld(index)) {
          throw new Error('test selection application held');
        }
      }
      return exec(statement, ...bindings);
    });
  });
}
