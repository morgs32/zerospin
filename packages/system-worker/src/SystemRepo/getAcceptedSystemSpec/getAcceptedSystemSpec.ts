import type { IDb } from '@zerospin/core/drizzle/types';
import {
  OwnerReleaseSchema,
  type IOwnerRelease,
} from '@zerospin/core/system/ownerReleaseDeployment';
import { makeFn } from '@zerospin/logger';
import { eq, sql } from 'drizzle-orm';
import * as Schema from 'effect/Schema';

import { AgentNodeVersionSchema } from '../../agentNodeProducer/AgentNodeVersionSchema.js';
import { readCurrentSystemSpecHash } from '../requireAcceptedSystemSpec.js';
import { systemRepoDbConfig } from '../systemRepoDbConfig.js';

export const AgentCatalogSelectionSchema = Schema.Union([
  Schema.Struct({
    ...OwnerReleaseSchema.members[0].fields,
    ...AgentNodeVersionSchema.fields,
  }),
  Schema.Struct({
    ...OwnerReleaseSchema.members[1].fields,
    ...AgentNodeVersionSchema.fields,
  }),
]);

export type IAgentCatalogSelection = typeof AgentCatalogSelectionSchema.Type;

/** Read the current SystemSpec, an exact snapshot, or the newest matching owner or Agent selection. */
export const getAcceptedSystemSpec = makeFn('SystemRepo.getAcceptedSystemSpec')(
  function* (props: {
    db: Pick<IDb<typeof systemRepoDbConfig>, 'select'>;
    selection: string | IOwnerRelease | IAgentCatalogSelection | undefined;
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
    } else if ('agentName' in selection) {
      // The next SystemSpec can retain the same owner release while omitting the installed Agent.
      const aggregate = 'aggregateName' in selection;
      const registry = aggregate ? '$.aggregateAgents' : '$.serviceAgents';
      const name = aggregate ? selection.aggregateName : selection.serviceName;
      const version = aggregate
        ? selection.aggregateVersion
        : selection.serviceVersion;
      const versionPath = aggregate ? '$.aggregateVersion' : '$.serviceVersion';
      filter = sql`EXISTS (
        SELECT 1 FROM json_each(${table.spec}, ${registry}) AS owner,
                      json_each(owner.value) AS agent
        WHERE owner.key = ${name} AND agent.key = ${selection.agentName}
          AND json_extract(agent.value, ${versionPath}) = ${version}
          AND json_extract(agent.value, '$.agentVersion') = ${selection.agentVersion}
      )`;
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
