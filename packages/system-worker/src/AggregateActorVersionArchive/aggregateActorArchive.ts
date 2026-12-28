import { RoutePattern } from '@remix-run/route-pattern';
import { VersionFromStringSchema } from '@zerospin/core/declaration/VersionSchema';
import type { IDb } from '@zerospin/core/drizzle/types';
import { sessionIdentity } from '@zerospin/core/identity/sameSessionIdentity';
import * as Schema from 'effect/Schema';

import type { IActorRow } from '../actorVersionHistory/actorRows.js';
import {
  actorVersionArchive,
  ArchiveCursorSchema,
  ArchiveLimitSchema,
  type IActorVersionArchive,
} from '../actorVersionHistory/actorVersionArchive.js';
import { aggregateActorChainName } from '../AggregateActorChain/aggregateActorChainName.js';
import {
  AggregateExposedPublicationSchema,
  type IAggregateExposedPublication,
} from '../aggregateSessionChain/aggregateExposedPublication.js';
import { makeRepoNameUtils } from '../makeDORepo/makeRepoNameUtils.js';
import { systemWorkerAbbreviations } from '../systemWorkerAbbreviations.js';

export const AggregateActorVersionKeySchema = Schema.Struct({
  ...aggregateActorChainName.keyCodec.fields,
  aggregateVersion: VersionFromStringSchema,
  actorVersion: VersionFromStringSchema,
});
export type IAggregateActorVersionKey =
  typeof AggregateActorVersionKeySchema.Type;

export const aggregateActorArchiveName = {
  abbreviation: systemWorkerAbbreviations.aggregateActorVersionArchive,
  keyCodec: Schema.Struct({
    ...AggregateActorVersionKeySchema.fields,
    firstAggregateIndex: VersionFromStringSchema,
  }),
  namePattern: RoutePattern.parse(
    '/:systemId/:aggregateId/:aggregateName/:aggregateVersion/:actorName/:actorVersion/:identity/:firstAggregateIndex',
  ),
};
export type IAggregateActorVersionArchiveKey =
  typeof aggregateActorArchiveName.keyCodec.Type;
export const aggregateActorArchiveNameUtils = makeRepoNameUtils(
  aggregateActorArchiveName,
);

const PageSchema = Schema.Struct({
  afterAggregateIndex: ArchiveCursorSchema,
  throughAggregateIndex: ArchiveCursorSchema,
  limit: ArchiveLimitSchema,
});

export type IAggregateActorVersionArchive = IActorVersionArchive<
  IAggregateActorVersionKey,
  IAggregateExposedPublication,
  typeof PageSchema.Type
>;

export function toAggregateActorRow({
  aggregateIndex,
  ...command
}: IAggregateExposedPublication): IActorRow {
  return { ...command, ownerIndex: aggregateIndex };
}
export function fromAggregateActorRow({
  ownerIndex,
  ...command
}: IActorRow): IAggregateExposedPublication {
  return { ...command, aggregateIndex: ownerIndex };
}

export function aggregateActorArchive(props: {
  db: IDb;
  activate: () => Promise<void>;
  key: IAggregateActorVersionArchiveKey;
}) {
  const {
    db,
    activate,
    key: { firstAggregateIndex, ...key },
  } = props;
  return actorVersionArchive({
    db,
    activate,
    key,
    expectedClaims: sessionIdentity(key),
    first: firstAggregateIndex,
    version: {
      ownerVersion: key.aggregateVersion,
      actorVersion: key.actorVersion,
    },
    keySchema: AggregateActorVersionKeySchema,
    commandSchema: AggregateExposedPublicationSchema,
    pageSchema: PageSchema,
    bounds: page => ({
      after: page.afterAggregateIndex,
      through: page.throughAggregateIndex,
    }),
    toRow: toAggregateActorRow,
    fromRow: fromAggregateActorRow,
  });
}
