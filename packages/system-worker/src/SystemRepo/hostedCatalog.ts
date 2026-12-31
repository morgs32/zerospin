import { VersionSchema } from '@zerospin/core/declaration/VersionSchema';
import type { IDb, ITx } from '@zerospin/core/drizzle/types';
import { hashSystemSpec } from '@zerospin/core/system/hashSystemSpec';
import {
  getOwnerReleaseBindingName,
  OwnerReleaseSchema,
  type IOwnerReleaseIdentity,
} from '@zerospin/core/system/ownerReleaseDeployment';
import type { ISystemSpec } from '@zerospin/core/system/types';
import { makeZerospinError } from '@zerospin/error';
import * as Effect from 'effect/Effect';
import * as Schema from 'effect/Schema';
import { isEqual } from 'es-toolkit';

import { getHostedReleases } from '../hostedBundleManifest.js';
import type { IHostedCatalogCommit } from '../hostedDeploymentAttempt.js';

import { getAcceptedSystemSpec } from './getAcceptedSystemSpec/getAcceptedSystemSpec.js';
import { hostedPlacement } from './hostedPlacement.js';
import { readAcceptedSystemSpecs } from './registerSystemSpec/readAcceptedSystemSpecs.js';
import {
  prepareSystemSpecRegistration,
  writeSystemSpecRegistration,
} from './registerSystemSpec/registerSystemSpecTx.js';
import {
  clearOwnerStartupCheckpoints,
  recordSelectionReadiness,
} from './selectionReadiness.js';
import {
  PENDING_OWNER_INITIALIZATION,
  type IOwnerInitialization,
  type systemRepoDbConfig,
} from './systemRepoDbConfig.js';

const agentFields = {
  agentName: Schema.NonEmptyString,
  agentVersion: VersionSchema,
};
const release = Schema.Union([
  Schema.Struct({
    serviceName: Schema.NonEmptyString,
    serviceVersion: VersionSchema,
    ...agentFields,
  }),
  Schema.Struct({
    aggregateName: Schema.NonEmptyString,
    aggregateVersion: VersionSchema,
    ...agentFields,
  }),
  OwnerReleaseSchema,
]);
const digest = Schema.String.check(Schema.isPattern(/^[a-f0-9]{64}$/u));
export const HostedReleaseScopeSchema = Schema.Struct({
  release,
  buildSha256: digest,
  installationId: Schema.String.check(Schema.isUUID(4)),
});
export const HostedReleaseRequestSchema = Schema.Struct({
  scope: HostedReleaseScopeSchema,
  versionId: Schema.NonEmptyString,
});
export const HostedReleasePinSchema = Schema.Struct({
  ...HostedReleaseScopeSchema.fields,
  versionId: Schema.NonEmptyString,
  namespaceIds: Schema.Record(
    Schema.NonEmptyString,
    Schema.NonEmptyString,
  ).check(Schema.isMinProperties(1)),
});
type IHostedReleasePin = typeof HostedReleasePinSchema.Type;
export type IHostedReleaseScope = typeof HostedReleaseScopeSchema.Type;

function releaseKey(release: IHostedReleaseScope['release']) {
  const owner = getOwnerReleaseBindingName(release);
  return 'agentName' in release
    ? JSON.stringify([owner, release.agentName, release.agentVersion])
    : owner;
}

export function readHostedPins(kv: DurableObjectStorage['kv'], hash: string) {
  return kv.get<IHostedReleasePin[]>('hosted-pins:' + hash) ?? [];
}

function readRetainedHostedPins(kv: DurableObjectStorage['kv']) {
  const retained = new Map<string, IHostedReleasePin>();
  for (const [, pins] of kv.list<IHostedReleasePin[]>({
    prefix: 'hosted-pins:',
  })) {
    for (const pin of pins) retained.set(hostedPlacement(pin.release), pin);
  }
  return retained;
}

/** Immutable owner executables remain installed when omitted from the serving selection. */
export function readRetainedHostedOwners(kv: DurableObjectStorage['kv']) {
  return [...readRetainedHostedPins(kv).values()].filter(
    pin => !('agentName' in pin.release),
  );
}

export const findHostedOwnerSpec = Effect.fn('SystemRepo.findHostedOwnerSpec')(
  function* (
    db: IDb<typeof systemRepoDbConfig>,
    kv: DurableObjectStorage['kv'],
    scope: IHostedReleaseScope,
    versionId: string,
  ) {
    if ('agentName' in scope.release) return null;
    const spec = yield* getAcceptedSystemSpec({ db, selection: scope.release });
    return spec && hasHostedPin(scope, versionId, readHostedPins(kv, spec.hash))
      ? spec
      : null;
  },
);

export function hasHostedPin(
  scope: IHostedReleaseScope,
  versionId: string,
  pins: ReturnType<typeof readHostedPins>,
) {
  return pins.some(
    pin =>
      typeof pin.installationId === 'string' &&
      pin.installationId === scope.installationId &&
      pin.buildSha256 === scope.buildSha256 &&
      pin.versionId === versionId &&
      isEqual(pin.release, scope.release),
  );
}

/** Check the complete provider manifest before any serving state changes. */
export const prepareHostedCatalog = Effect.fn(
  'SystemRepo.prepareHostedCatalog',
)(function* (props: {
  db: IDb<typeof systemRepoDbConfig>;
  kv: DurableObjectStorage['kv'];
  systemId: string;
  spec: ISystemSpec;
  pins: readonly IHostedReleasePin[];
}) {
  const { db, kv, systemId, spec, pins } = props;
  if (hashSystemSpec(spec) !== spec.hash) {
    return yield* makeZerospinError('system-spec-hash-mismatch');
  }
  const required = new Set(getHostedReleases(spec).map(releaseKey));
  const { acceptedPins } = yield* readAcceptedSystemSpecs(db);
  const retainedPins = readRetainedHostedPins(kv);
  const ownerReleases: IOwnerReleaseIdentity[] = [];
  for (const entry of pins) {
    if (!required.delete(releaseKey(entry.release))) {
      return yield* makeZerospinError('zerospin-owner-release-pins-invalid');
    }
    const retained = retainedPins.get(hostedPlacement(entry.release));
    if (retained && !isEqual(retained, entry)) {
      return yield* makeZerospinError('zerospin-owner-release-pin-conflict');
    }
    if ('agentName' in entry.release) continue;
    const existing = acceptedPins.get(
      getOwnerReleaseBindingName(entry.release),
    );
    ownerReleases.push({
      systemId,
      release: entry.release,
      versionId: entry.versionId,
      specHash: existing?.specHash ?? spec.hash,
    });
  }
  if (required.size) {
    return yield* makeZerospinError('zerospin-owner-release-pins-invalid');
  }
  const registration = yield* prepareSystemSpecRegistration({
    db,
    kv,
    systemId,
    spec,
    ownerReleases,
  });
  return { spec, pins, registration };
});

/** Register the selected catalog and exact pins together before owner initialization. */
export function commitHostedCatalog(
  tx: ITx<typeof systemRepoDbConfig>,
  kv: DurableObjectStorage['kv'],
  catalog: Effect.Success<ReturnType<typeof prepareHostedCatalog>>,
  attempt: IHostedCatalogCommit,
) {
  const pending = kv.get<IOwnerInitialization>(PENDING_OWNER_INITIALIZATION);
  const { registration, spec } = catalog;
  if (registration) {
    Effect.runSync(writeSystemSpecRegistration(tx, kv, registration));
  }
  // Superseding a verified attempt must also deliver omissions still owed to warm Chains.
  const previous = registration ? registration.previous : spec;
  const owed = new Map(
    pending?.hosted?.owners?.services.map(row => [
      row.serviceName,
      row.startupVersions,
    ]),
  );
  const names = new Set([
    ...Object.keys(previous?.services ?? {}),
    ...Object.keys(spec.services),
    ...owed.keys(),
  ]);
  const services = [];
  for (const serviceName of names) {
    const prior = previous?.services[serviceName]?.releases ?? {};
    const desired = spec.services[serviceName]?.releases ?? {};
    if (
      !owed.has(serviceName) &&
      isEqual(Object.keys(prior), Object.keys(desired))
    ) {
      continue;
    }
    const startupVersions = Object.values(desired)
      .map(release => release.version)
      .filter(
        version => !prior[version] || owed.get(serviceName)?.includes(version),
      );
    services.push({ serviceName, startupVersions });
  }
  const { acceptanceOrder, attemptId, catalogOrder } = attempt;
  if (pending && pending.hosted?.attemptId !== attemptId) {
    clearOwnerStartupCheckpoints(kv, pending);
  }
  kv.put<IOwnerInitialization>(PENDING_OWNER_INITIALIZATION, {
    hash: spec.hash,
    hosted: {
      acceptanceOrder,
      attemptId,
      catalogOrder,
      // A new attempt can resume the same selection after only its Agents failed.
      owners: registration || pending?.hosted?.owners ? { services } : null,
    },
  });
  recordSelectionReadiness(kv, spec, 'pending');
  kv.put('hosted-pins:' + catalog.spec.hash, catalog.pins);
}
