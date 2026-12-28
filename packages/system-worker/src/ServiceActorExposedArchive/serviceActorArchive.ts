import { RoutePattern } from '@remix-run/route-pattern';
import { VersionFromStringSchema } from '@zerospin/core/declaration/VersionSchema';
import type { IDb } from '@zerospin/core/drizzle/types';
import { serviceResolutionClaims } from '@zerospin/core/serviceSession/serviceResolutionClaims';
import * as Schema from 'effect/Schema';

import type { IActorRow } from '../actorVersionHistory/actorRows.js';
import {
  actorVersionArchive,
  ArchiveCursorSchema,
  ArchiveLimitSchema,
  type IActorVersionArchive,
} from '../actorVersionHistory/actorVersionArchive.js';
import { makeRepoNameUtils } from '../makeDORepo/makeRepoNameUtils.js';
import { serviceActorChainName } from '../ServiceActorChain/serviceActorChainName.js';
import { ServiceExposedPublicationSchema } from '../serviceProjection/serviceExposedPublication.js';
import type { IServiceExposedPublication } from '../serviceProjection/serviceProjectionDbConfig.js';
import { systemWorkerAbbreviations } from '../systemWorkerAbbreviations.js';

export const ServiceActorVersionKeySchema = Schema.Struct({
  ...serviceActorChainName.keyCodec.fields,
  serviceVersion: VersionFromStringSchema,
  actorVersion: VersionFromStringSchema,
});
export type IServiceActorVersionKey = typeof ServiceActorVersionKeySchema.Type;

export const serviceActorArchiveName = {
  abbreviation: systemWorkerAbbreviations.serviceActorVersionArchive,
  keyCodec: Schema.Struct({
    ...ServiceActorVersionKeySchema.fields,
    firstServiceIndex: VersionFromStringSchema,
  }),
  namePattern: RoutePattern.parse(
    '/:systemId/:serviceName/:serviceVersion/:actorName/:actorVersion/:identity/:firstServiceIndex',
  ),
};
export type IServiceActorVersionArchiveKey =
  typeof serviceActorArchiveName.keyCodec.Type;
export const serviceActorArchiveNameUtils = makeRepoNameUtils(
  serviceActorArchiveName,
);

const PageSchema = Schema.Struct({
  afterServiceIndex: ArchiveCursorSchema,
  throughServiceIndex: ArchiveCursorSchema,
  limit: ArchiveLimitSchema,
});

export type IServiceActorVersionArchive = IActorVersionArchive<
  IServiceActorVersionKey,
  IServiceExposedPublication,
  typeof PageSchema.Type
>;

export function toServiceActorRow({
  serviceIndex,
  ...command
}: IServiceExposedPublication): IActorRow {
  return { ...command, ownerIndex: serviceIndex };
}
export function fromServiceActorRow({
  ownerIndex,
  ...command
}: IActorRow): IServiceExposedPublication {
  return { ...command, serviceIndex: ownerIndex };
}

export function serviceActorArchive(props: {
  db: IDb;
  activate: () => Promise<void>;
  key: IServiceActorVersionArchiveKey;
}) {
  const {
    db,
    activate,
    key: { firstServiceIndex, ...key },
  } = props;
  return actorVersionArchive({
    db,
    activate,
    key,
    expectedClaims: serviceResolutionClaims(key),
    first: firstServiceIndex,
    version: {
      ownerVersion: key.serviceVersion,
      actorVersion: key.actorVersion,
    },
    keySchema: ServiceActorVersionKeySchema,
    commandSchema: ServiceExposedPublicationSchema,
    pageSchema: PageSchema,
    bounds: page => ({
      after: page.afterServiceIndex,
      through: page.throughServiceIndex,
    }),
    toRow: toServiceActorRow,
    fromRow: fromServiceActorRow,
  });
}
