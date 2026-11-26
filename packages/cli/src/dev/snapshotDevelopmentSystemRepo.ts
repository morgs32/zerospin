import fs from 'node:fs/promises';
import path from 'node:path';

/** Snapshot SystemRepo without bringing Workerd's alarm scheduler into preflight. */
export async function snapshotDevelopmentSystemRepo(
  persistPath: string,
  snapshotPath: string,
  workerName: string,
) {
  const namespace = workerName + '-SystemRepo';
  const objectDirectory = path.join('v3', 'do');
  const namespaces: string[] = await fs
    .readdir(path.join(persistPath, objectDirectory))
    .catch(async (error: unknown) => {
      if (
        error instanceof Error &&
        'code' in error &&
        error.code === 'ENOENT'
      ) {
        await fs.access(persistPath);
        return [];
      }
      throw error;
    });
  if (!namespaces.includes(namespace)) {
    const retained = namespaces.find(name => name.endsWith('-SystemRepo'));
    if (retained) {
      throw new Error(
        `Local storage contains ${retained} but the configured Worker uses ${namespace}.`,
      );
    }
    return;
  }
  const source = path.join(persistPath, objectDirectory, namespace);
  const destination = path.join(snapshotPath, objectDirectory, namespace);
  const files = await fs.readdir(source);
  // A journal without its database must also fail the snapshot.
  const databases = new Set(
    files
      .map(file => file.replace(/-(?:wal|shm|journal)$/u, ''))
      .filter(file => file.endsWith('.sqlite') && file !== 'metadata.sqlite'),
  );
  if (!databases.size) return;
  await fs.mkdir(destination, { recursive: true });
  const { backup, DatabaseSync } = await import('node:sqlite');
  for (const file of databases) {
    const sourceFile = path.join(source, file);
    if (
      !/^[a-f0-9]{64}\.sqlite$/u.test(file) ||
      !(await fs.lstat(sourceFile)).isFile()
    ) {
      throw new Error(`Invalid local SystemRepo database at ${sourceFile}.`);
    }
    const db = new DatabaseSync(sourceFile, { readOnly: true });
    try {
      await backup(db, path.join(destination, file));
    } finally {
      db.close();
    }
  }
}
