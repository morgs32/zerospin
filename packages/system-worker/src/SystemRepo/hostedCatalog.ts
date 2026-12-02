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
import { isEqual, mapValues } from 'es-toolkit';

import { readAcceptedSystemSpecs } from './registerSystemSpec/readAcceptedSystemSpecs.js';
import {
  prepareSystemSpecRegistration,
  writeSystemSpecRegistration,
} from './registerSystemSpec/registerSystemSpecTx.js';
import type { systemRepoDbConfig } from './systemRepoDbConfig.js';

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

export function getHostedReleases(spec: ISystemSpec) {
  const releases: IHostedReleaseScope['release'][] = [];
  mapValues(spec.aggregates, (owner, aggregateName) =>
    mapValues(owner.releases, ({ version }) =>
      releases.push({ aggregateName, aggregateVersion: version }),
    ),
  );
  mapValues(spec.services, (owner, serviceName) =>
    mapValues(owner.releases, ({ version }) =>
      releases.push({ serviceName, serviceVersion: version }),
    ),
  );
  mapValues(spec.aggregateAgents, (agents, aggregateName) =>
    mapValues(agents, (selection, agentName) =>
      releases.push({ aggregateName, agentName, ...selection }),
    ),
  );
  mapValues(spec.serviceAgents, (agents, serviceName) =>
    mapValues(agents, (selection, agentName) =>
      releases.push({ serviceName, agentName, ...selection }),
    ),
  );
  return releases;
}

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
      pins.some(entry => !prior.some(existing => isEqual(existing, entry))))
  ) {
    return yield* makeZerospinError('zerospin-owner-release-pin-conflict');
  }
  const registration = yield* prepareSystemSpecRegistration(db, {
    spec,
    ownerReleases,
  });
  return { spec, pins, registration };
});

/** Participate in the same storage transaction as the serving order and wake gate. */
export function commitHostedCatalog(
  tx: ITx<typeof systemRepoDbConfig>,
  kv: DurableObjectStorage['kv'],
  catalog: Effect.Success<ReturnType<typeof prepareHostedCatalog>>,
) {
  if (catalog.registration) {
    writeSystemSpecRegistration(tx, kv, catalog.registration);
  }
  kv.put('hosted-pins:' + catalog.spec.hash, catalog.pins);
  for (const entry of catalog.pins) {
    if ('agentName' in entry.release) {
      kv.put(latestAgentKey(entry.release), entry);
    }
  }
}
