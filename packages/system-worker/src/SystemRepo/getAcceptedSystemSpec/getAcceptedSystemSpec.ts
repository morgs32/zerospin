import type { IDb } from '@zerospin/core/drizzle/types';
import type { IOwnerRelease } from '@zerospin/core/system/ownerReleaseDeployment';
import { makeFn } from '@zerospin/logger';
import { eq, sql } from 'drizzle-orm';

import { readCurrentSystemSpecHash } from '../requireAcceptedSystemSpec.js';
import { systemRepoDbConfig } from '../systemRepoDbConfig.js';

/** Read the current SystemSpec, an exact snapshot, or the newest snapshot declaring the requested owner release. */
export const getAcceptedSystemSpec = makeFn('SystemRepo.getAcceptedSystemSpec')(
  function* (props: {
    db: IDb<typeof systemRepoDbConfig>;
    selection: string | IOwnerRelease | undefined;
  }) {
    const { db, selection } = props;
    const table = systemRepoDbConfig.schema.acceptedSystemSpecs;
    let filter;
    if (selection === undefined) {
      const currentHash = readCurrentSystemSpecHash(db);
      if (currentHash === undefined) return null;
      filter = eq(table.hash, currentHash);
    } else if (typeof selection === 'string') {
      filter = eq(table.hash, selection);
    } else {
      const aggregate = 'aggregateName' in selection;
      const registry = aggregate ? '$.aggregates' : '$.services';
      const name = aggregate ? selection.aggregateName : selection.serviceName;
      const version = aggregate
        ? selection.aggregateVersion
        : selection.serviceVersion;
      filter = sql`EXISTS (
        SELECT 1 FROM json_each(${table.spec}, ${registry}) AS owner,
                      json_each(owner.value, '$.releases') AS release
        WHERE owner.key = ${name} AND release.key = ${String(version)}
      )`;
    }
    const row = db
      .select()
      .from(table)
      .where(filter)
      .orderBy(sql`rowid DESC`)
      .limit(1)
      .get();
    if (row === undefined) return null;
    const { spec } =
      yield* systemRepoDbConfig.tables.acceptedSystemSpecs.decodeRow(row);
    return spec;
  },
);
