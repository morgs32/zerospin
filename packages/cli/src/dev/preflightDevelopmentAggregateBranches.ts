import { constants } from 'node:fs';
import fs from 'node:fs/promises';
import path from 'node:path';
import type { DatabaseSync } from 'node:sqlite';
import { pathToFileURL } from 'node:url';

import type { ISystemSpec } from '@zerospin/core/system/types';

function missingFile(error: unknown) {
  return error instanceof Error && 'code' in error && error.code === 'ENOENT';
}

async function localObjectFiles(directory: string) {
  const files = await fs.readdir(directory).catch((error: unknown) => {
    if (missingFile(error)) return [];
    throw error;
  });
  const databases = new Set(
    files
      .map(file => file.replace(/-(?:wal|shm|journal)$/u, ''))
      .filter(file => file.endsWith('.sqlite') && file !== 'metadata.sqlite'),
  );
  return [...databases].sort().map(file => {
    if (!/^[a-f0-9]{64}\.sqlite$/u.test(file)) {
      throw new Error(
        `Invalid local Durable Object database at ${path.join(directory, file)}.`,
      );
    }
    return path.join(directory, file);
  });
}

async function fileStamp(file: string) {
  try {
    const stat = await fs.lstat(file, { bigint: true });
    if (!stat.isFile()) {
      throw new Error(`Invalid local SQLite file at ${file}.`);
    }
    return `${stat.ino}/${stat.size}/${stat.ctimeNs}`;
  } catch (error) {
    if (missingFile(error)) return null;
    throw error;
  }
}

/** SQLite can create sidecars even on a read-only connection. Open checkpointed files as
 * immutable, and let SQLite read committed journal/WAL data only from a private copy. */
async function inspectDatabase<T>(
  file: string,
  scratch: string,
  inspect: (db: DatabaseSync) => T,
) {
  const parts = [file, file + '-wal', file + '-journal'];
  const stamps = () => Promise.all(parts.map(fileStamp));
  const before = await stamps();
  if (before[0] === null) {
    throw new Error(`Missing local SQLite database at ${file}.`);
  }
  const { DatabaseSync } = await import('node:sqlite');
  const inspectFile = (name: string, readOnly: boolean) => {
    using db = new DatabaseSync(name, { readOnly });
    return inspect(db);
  };
  let result: T;
  if (before[1] === null && before[2] === null) {
    const uri = pathToFileURL(file);
    uri.searchParams.set('immutable', '1');
    result = inspectFile(uri.href, true);
  } else {
    const temp = await fs.mkdtemp(path.join(scratch, 'aggregate-preflight-'));
    try {
      for (const [index, part] of parts.entries()) {
        if (before[index] !== null) {
          await fs.copyFile(
            part,
            path.join(temp, path.basename(part)),
            constants.COPYFILE_FICLONE,
          );
        }
      }
      result = inspectFile(path.join(temp, path.basename(file)), false);
    } finally {
      await fs.rm(temp, { recursive: true, force: true });
    }
  }
  const after = await stamps();
  if (after.some((value, index) => value !== before[index])) {
    throw new Error(
      `Local Durable Object storage changed during preflight at ${file}. Stop the serving development process and retry.`,
    );
  }
  return result;
}

/** A removed local owner Worker cannot finish a branch that still fences original execution. */
export async function preflightDevelopmentAggregateBranches(
  persistPath: string,
  workerName: string,
  spec: Pick<ISystemSpec, 'aggregates'>,
  scratch: string,
) {
  const objectDirectory = path.join(persistPath, 'v3', 'do');
  const catalogs = await localObjectFiles(
    path.join(objectDirectory, workerName + '-SystemRepo'),
  );
  let removesBranch = false;
  for (const file of catalogs) {
    removesBranch = await inspectDatabase(file, scratch, db => {
      if (
        !db
          .prepare(
            "SELECT 1 FROM sqlite_schema WHERE type = 'table' AND name = 'acceptedSystemSpecs'",
          )
          .get()
      ) {
        return false;
      }
      const branches = db
        .prepare(`
        SELECT DISTINCT a.key AS aggregateName, r.key AS aggregateVersion
        FROM acceptedSystemSpecs, json_each(spec, '$.aggregates') a, json_each(a.value, '$.releases') r
        WHERE json_type(r.value, '$.branchFrom') = 'integer'
      `)
        .iterate();
      for (const branch of branches) {
        if (
          !spec.aggregates[String(branch.aggregateName)]?.releases[
            Number(branch.aggregateVersion)
          ]
        ) {
          return true;
        }
      }
      return false;
    });
    if (removesBranch) break;
  }
  if (!removesBranch) return;

  const chains = await localObjectFiles(
    path.join(objectDirectory, workerName + '-AggregateChain'),
  );
  for (const file of chains) {
    await inspectDatabase(file, scratch, db => {
      // Older fixed schemas are checked by normal storage preflight.
      if (
        !db
          .prepare(
            "SELECT 1 FROM pragma_table_info('replaySubscribers') WHERE name = 'branchFrom'",
          )
          .get()
      ) {
        return;
      }
      const pending = db
        .prepare(`
        SELECT aggregateVersion, initializationThroughIndex FROM replaySubscribers
        WHERE branchFrom IS NOT NULL AND acknowledgedAggregateIndex < initializationThroughIndex
      `)
        .all();
      if (pending.length === 0) return;
      const aggregateName = db
        .prepare(
          'SELECT aggregateName FROM commandProgress WHERE singleton = 1',
        )
        .get()?.aggregateName;
      if (typeof aggregateName !== 'string') {
        throw new Error(`Missing AggregateChain identity at ${file}.`);
      }
      for (const branch of pending) {
        if (
          !spec.aggregates[aggregateName]?.releases[
            Number(branch.aggregateVersion)
          ]
        ) {
          throw new Error(
            `AggregateChain ${path.basename(file, '.sqlite')} still needs ${aggregateName}@${branch.aggregateVersion} to finish branchFrom through aggregateIndex ${branch.initializationThroughIndex}. Keep this release in the local SystemSpec until AggregateChain acknowledges the import.`,
          );
        }
      }
    });
  }
}
