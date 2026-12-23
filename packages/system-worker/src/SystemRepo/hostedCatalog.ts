import { VersionSchema } from '@zerospin/core/declaration/VersionSchema';
import type { IDb, ITx } from '@zerospin/core/drizzle/types';
import { hashSystemSpec } from '@zerospin/core/system/hashSystemSpec';
import {
  getOwnerReleaseBindingName,
  OwnerReleaseSchema,
  type IOwnerReleaseIdentity,
} from '@zerospin/core/system/ownerReleaseDeployment';
import { SystemSpecSchema } from '@zerospin/core/system/SystemSpecSchema';
import type { ISystemSpec } from '@zerospin/core/system/types';
import { makeZerospinError, mapParseError } from '@zerospin/error';
import * as Effect from 'effect/Effect';
import * as Schema from 'effect/Schema';
import { isEqual } from 'es-toolkit';

import { getHostedReleases } from '../hostedBundleManifest.js';
import type { IHostedDeploymentAttempt } from '../hostedDeploymentAttempt.js';

import { getAcceptedSystemSpec } from './getAcceptedSystemSpec/getAcceptedSystemSpec.js';
import { readAcceptedSystemSpecs } from './registerSystemSpec/readAcceptedSystemSpecs.js';
import {
  prepareSystemSpecRegistration,
  writeSystemSpecRegistration,
} from './registerSystemSpec/registerSystemSpecTx.js';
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
const pin = Schema.Struct({
  ...HostedReleaseScopeSchema.fields,
  versionId: Schema.NonEmptyString,
});
export type IHostedReleasePin = typeof pin.Type;
export type IHostedReleaseScope = typeof HostedReleaseScopeSchema.Type;

function releaseKey(release: IHostedReleaseScope['release']) {
  const owner = getOwnerReleaseBindingName(release);
  return 'agentName' in release
    ? JSON.stringify([owner, release.agentName, release.agentVersion])
    : owner;
}

function latestAgentKey(
  release: IHostedReleaseScope['release'] & { agentName: string },
) {
  const owner =
    'serviceName' in release
      ? ['service', release.serviceName]
      : ['aggregate', release.aggregateName];
  return 'hosted-last-agent:' + JSON.stringify([...owner, release.agentName]);
}

export function readLastAgentPin(
  kv: DurableObjectStorage['kv'],
  release: IHostedReleaseScope['release'] & { agentName: string },
) {
  return kv.get<IHostedReleasePin>(latestAgentKey(release));
}

export function readHostedPins(kv: DurableObjectStorage['kv'], hash: string) {
  return kv.get<IHostedReleasePin[]>('hosted-pins:' + hash) ?? [];
}

/** Immutable owner executables remain installed when omitted from the serving selection. */
export function readRetainedHostedOwners(kv: DurableObjectStorage['kv']) {
  const owners = new Map<string, IHostedReleasePin>();
  for (const [, pins] of kv.list<IHostedReleasePin[]>({
    prefix: 'hosted-pins:',
  })) {
    for (const pin of pins) {
      if (!('agentName' in pin.release)) {
        owners.set(releaseKey(pin.release), pin);
      }
    }
  }
  return [...owners.values()];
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

/** Recognize the last installed named Agent only when the serving catalog has no replacement. */
export function isRemovedHostedAgent(
  kv: DurableObjectStorage['kv'],
  scope: IHostedReleaseScope,
  versionId: string,
  pins: readonly IHostedReleasePin[],
) {
  const { release } = scope;
  if (!('agentName' in release)) return false;
  const last = readLastAgentPin(kv, release);
  return (
    last !== undefined &&
    hasHostedPin(scope, versionId, [last]) &&
    !pins.some(
      pin =>
        'agentName' in pin.release &&
        latestAgentKey(pin.release) === latestAgentKey(release),
    )
  );
}

/** Check the complete provider manifest before any serving state changes. */
export const prepareHostedCatalog = Effect.fn(
  'SystemRepo.prepareHostedCatalog',
)(function* (
  db: IDb<typeof systemRepoDbConfig>,
  kv: DurableObjectStorage['kv'],
  systemId: string,
  candidate: ISystemSpec,
  input: readonly IHostedReleasePin[],
) {
  const invalid = mapParseError({
    code: 'system-spec-invalid',
    prefix: 'Invalid hosted deployment catalog',
  });
  const spec = yield* Schema.decodeUnknownEffect(SystemSpecSchema)(candidate, {
    onExcessProperty: 'error',
  }).pipe(invalid);
  const pins = yield* Schema.decodeUnknownEffect(Schema.Array(pin))(input, {
    onExcessProperty: 'error',
  }).pipe(invalid);
  if (hashSystemSpec(spec) !== spec.hash) {
    return yield* makeZerospinError('system-spec-hash-mismatch');
  }
  const required = new Set(getHostedReleases(spec).map(releaseKey));
  const { acceptedPins } = yield* readAcceptedSystemSpecs(db);
  const ownerReleases: IOwnerReleaseIdentity[] = [];
  for (const entry of pins) {
    if (!required.delete(releaseKey(entry.release))) {
      return yield* makeZerospinError('zerospin-owner-release-pins-invalid');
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
  const prior = kv.get<IHostedReleasePin[]>('hosted-pins:' + spec.hash);
  if (
    prior &&
    (pins.length !== prior.length ||
      pins.some(
        entry =>
          !prior.some(existing => {
            if (isEqual(existing, entry)) return true;
            // A failed cutover can restore the same Agent build under a new native version.
            return (
              'agentName' in entry.release &&
              isEqual(existing.release, entry.release) &&
              existing.buildSha256 === entry.buildSha256 &&
              isEqual(readLastAgentPin(kv, entry.release), entry)
            );
          }),
      ))
  ) {
    return yield* makeZerospinError('zerospin-owner-release-pin-conflict');
  }
  const registration = yield* prepareSystemSpecRegistration(db, kv, {
    spec,
    ownerReleases,
  });
  return { spec, pins, registration };
});

/** Publish the selected catalog and exact pins in the transaction that opens the wake gate. */
export function commitHostedCatalog(
  tx: ITx<typeof systemRepoDbConfig>,
  kv: DurableObjectStorage['kv'],
  catalog: Effect.Success<ReturnType<typeof prepareHostedCatalog>>,
  attempt: IHostedDeploymentAttempt,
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
  const { acceptanceOrder, attemptId } = attempt;
  kv.put<IOwnerInitialization>(PENDING_OWNER_INITIALIZATION, {
    hash: spec.hash,
    hosted: {
      acceptanceOrder,
      attemptId,
      // A new attempt can resume the same selection after only its Agents failed.
      owners: registration || pending?.hosted?.owners ? { services } : null,
    },
  });
  writeHostedPins(kv, catalog.spec.hash, catalog.pins);
}

export function writeHostedPins(
  kv: DurableObjectStorage['kv'],
  hash: string,
  pins: readonly IHostedReleasePin[],
) {
  pins = pins.map(({ release, buildSha256, installationId, versionId }) => ({
    release,
    buildSha256,
    installationId,
    versionId,
  }));
  kv.put('hosted-pins:' + hash, pins);
  for (const entry of pins) {
    if ('agentName' in entry.release) {
      kv.put(latestAgentKey(entry.release), entry);
    }
  }
}
