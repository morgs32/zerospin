import { makeZerospinError } from '@zerospin/error';
import * as Schema from 'effect/Schema';
import { isEqual } from 'es-toolkit';

import { ReleaseSpecSchema } from '../declaration/ReleaseSpecSchemas.ts';
import { VersionSchema } from '../declaration/VersionSchema.ts';
import { sha256 } from '../utils/sha256.ts';

/** Check command provenance, subscription delivery, resolution storage and scheduled admission before enrolling any owner. */
export const SYSTEM_WORKER_STORAGE_LAYOUT =
  'aggregate-recovery-v2-flat-outcome-v1-selection-v1-continuation-v1-origin-v1-private-subscription-v2-resolution-v2-outcome-columns-v1-scheduled-command-v1';
export function systemWorkerStorageLayoutMismatch(
  source: string,
  observed: unknown,
) {
  const layout = typeof observed === 'string' ? observed : 'no layout marker';
  return makeZerospinError({
    code: 'system-worker-storage-layout-incompatible',
    message: `SystemWorker storage requires ${SYSTEM_WORKER_STORAGE_LAYOUT}. ${source} reported ${layout}.`,
  });
}

export const OWNER_RELEASE_BINDING_PREFIX = 'ZEROSPIN_RELEASE_';
export const VERIFY_OWNER_RELEASE_BINDING_PATH =
  '/__zerospin/verify-owner-release-binding';
export const PREPARE_AGGREGATE_REPLAY_PATH =
  '/__zerospin/prepare-aggregate-replay';
export const PREPARE_SERVICE_REPLAY_PATH = '/__zerospin/prepare-service-replay';
export const RUN_OWNER_OPERATION_PATH = '/__zerospin/run-owner-operation';

export const OwnerReleaseSchema = Schema.Union([
  Schema.Struct({
    aggregateName: Schema.NonEmptyString,
    aggregateVersion: VersionSchema,
  }),
  Schema.Struct({
    serviceName: Schema.NonEmptyString,
    serviceVersion: VersionSchema,
  }),
]);

export type IOwnerRelease = typeof OwnerReleaseSchema.Type;

export const OwnerReleaseIdentitySchema = Schema.Struct({
  systemId: Schema.NonEmptyString,
  release: OwnerReleaseSchema,
  versionId: Schema.NonEmptyString,
  specHash: Schema.String.check(Schema.isPattern(/^[a-f0-9]{64}$/u)),
});

export type IOwnerReleaseIdentity = typeof OwnerReleaseIdentitySchema.Type;

export const ReviewedCatalogSchema = Schema.Struct({
  systemId: Schema.NonEmptyString,
  incumbentSpecHash: Schema.NullOr(OwnerReleaseIdentitySchema.fields.specHash),
  acceptedOwnerReleases: Schema.Array(OwnerReleaseIdentitySchema),
});

export type IReviewedCatalog = typeof ReviewedCatalogSchema.Type;

/** A preparation is valid only for the System, selection and bindings it reviewed. */
export function matchesReviewedCatalog(props: {
  reviewed: IReviewedCatalog;
  systemId: string;
  incumbentSystemSpec: { hash: string } | null;
  acceptedOwnerReleases: readonly IOwnerReleaseIdentity[];
}) {
  const { reviewed, systemId, incumbentSystemSpec, acceptedOwnerReleases } =
    props;
  if (
    systemId !== reviewed.systemId ||
    (incumbentSystemSpec?.hash ?? null) !== reviewed.incumbentSpecHash ||
    acceptedOwnerReleases.length !== reviewed.acceptedOwnerReleases.length
  ) {
    return false;
  }

  // Catalog reads have no ordering guarantee. Consume each binding exactly once.
  const expected = new Map(
    reviewed.acceptedOwnerReleases.map(pin => [
      getOwnerReleaseBindingName(pin.release),
      pin,
    ]),
  );
  for (const pin of acceptedOwnerReleases) {
    const name = getOwnerReleaseBindingName(pin.release);
    if (!isEqual(expected.get(name), pin)) return false;
    expected.delete(name);
  }
  return expected.size === 0;
}

export const OwnerReleaseDeclarationSchema = Schema.Struct({
  identity: OwnerReleaseIdentitySchema,
  releaseSpec: ReleaseSpecSchema,
  deploymentId: Schema.optionalKey(Schema.NonEmptyString),
});

export function ownerReleaseKey(release: IOwnerRelease): string {
  return JSON.stringify(
    'aggregateName' in release
      ? ['aggregate', release.aggregateName, release.aggregateVersion]
      : ['service', release.serviceName, release.serviceVersion],
  );
}

export function getOwnerReleaseBindingName(release: IOwnerRelease) {
  return `${OWNER_RELEASE_BINDING_PREFIX}${sha256(ownerReleaseKey(release)).toUpperCase()}` as const;
}

export function getOwnerReleaseWorkerName(
  stableWorkerName: string,
  release: IOwnerRelease,
): string {
  const digest = sha256(
    JSON.stringify([stableWorkerName, ownerReleaseKey(release)]),
  );
  const suffix = '-release-' + digest.slice(0, 24);
  return stableWorkerName.slice(0, 63 - suffix.length) + suffix;
}

/** The class binding identifies the family; owner and Agent names identify its placement. */
export function getAgentNamespaceBindingName<BINDING extends string>(
  namespace: BINDING,
  ownerName: string,
  agentName: string,
) {
  const digest = sha256(JSON.stringify([ownerName, agentName]));
  return `${namespace}__${digest.toUpperCase()}` as const;
}
