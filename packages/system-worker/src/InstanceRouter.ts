import { getDeclaredOwnerRelease } from '@zerospin/core/system/getReleaseDependencies';
import {
  OwnerReleaseSchema,
  type IOwnerRelease,
} from '@zerospin/core/system/ownerReleaseDeployment';
import {
  AggregateApiAddress,
  type NamedAggregateApiAddress,
} from '@zerospin/core/systemApi/IReleaseApiGatewayRpc';
import { mapParseError } from '@zerospin/error';
import { WorkerEntrypoint } from 'cloudflare:workers';
import * as Effect from 'effect/Effect';
import * as Schema from 'effect/Schema';
import { isEqual } from 'es-toolkit';

import { getAggregateVersionRepo } from './AggregateVersionRepo/getAggregateVersionRepo.js';
import { readGrantedNamedAggregateApi } from './AggregateVersionRepo/readAggregateApi.js';
import {
  ExternalInvocationRead,
  type IExternalInvocationRead,
} from './externalOperations/externalInvocationRead.js';
import { getEmittingSystemSpec } from './ownerOperations/getEmittingSystemSpec.js';
import { getServiceVersionRepo } from './ServiceVersionRepo/getServiceVersionRepo.js';
import { getInstanceSystemId } from './workerConfiguration/getInstanceSystemId.js';

async function declaration(release: IOwnerRelease) {
  const spec = await Effect.runPromise(getEmittingSystemSpec(release));
  return getDeclaredOwnerRelease(spec, release);
}

const AggregateApiRead = Schema.Struct({
  release: OwnerReleaseSchema,
  address: AggregateApiAddress,
  method: Schema.NonEmptyString,
});

export async function readGrantedAggregateApi(
  release: IOwnerRelease,
  props: typeof AggregateApiAddress.Type,
  method: string,
  input: unknown,
) {
  const { release: source, address } = Effect.runSync(
    Schema.decodeUnknownEffect(AggregateApiRead)(
      { release, address: props, method },
      { onExcessProperty: 'error' },
    ).pipe(
      mapParseError({
        code: 'release-api-address-invalid',
        prefix: 'Invalid Aggregate API read',
      }),
    ),
  );
  const { declared } = await declaration(source);
  const methods = declared.aggregateApiGrants
    ?.filter(
      grant =>
        grant.aggregateName === address.aggregateName &&
        grant.aggregateVersion === address.aggregateVersion,
    )
    .flatMap(grant => grant.methods);
  if (!methods?.includes(method)) {
    throw new Error('Aggregate API read not granted to this owner release');
  }
  const repo = await Effect.runPromise(
    getAggregateVersionRepo({
      key: { systemId: getInstanceSystemId(), ...address },
    }),
  );
  return repo.readReleaseApi(method, input);
}

const ExternalServiceApiRead = Schema.Struct({
  release: OwnerReleaseSchema,
  contractName: Schema.NonEmptyString,
  alias: Schema.NonEmptyString,
  method: Schema.Union([Schema.NonEmptyString, ExternalInvocationRead]),
});

export async function readGrantedServiceApi(
  release: IOwnerRelease,
  contractName: string,
  alias: string,
  method: string | IExternalInvocationRead,
  input: unknown,
) {
  const { release: source, method: read } = Effect.runSync(
    Schema.decodeUnknownEffect(ExternalServiceApiRead)(
      { release, contractName, alias, method },
      { onExcessProperty: 'error' },
    ).pipe(
      mapParseError({
        code: 'release-api-address-invalid',
        prefix: 'Invalid external Service API read',
      }),
    ),
  );
  if (typeof read !== 'string') {
    const { source: address, externalContractName } = read;
    const ownerRelease =
      'aggregateId' in address
        ? {
            aggregateName: address.aggregateName,
            aggregateVersion: address.aggregateVersion,
          }
        : address;
    if (
      !isEqual(source, ownerRelease) ||
      externalContractName !== contractName ||
      read.alias !== alias
    ) {
      throw new Error(
        'Service API read not granted to this external invocation',
      );
    }
  }
  const { owner, declared } = await declaration(source);
  const contractVersion = declared.external[contractName];
  const dependency =
    contractVersion === undefined
      ? undefined
      : owner?.contractVersions[contractName]?.[contractVersion]?.external
          ?.serviceApis?.[alias];
  if (
    !dependency?.methods.includes(typeof read === 'string' ? read : read.method)
  ) {
    throw new Error('Service API read not granted to this external contract');
  }
  const { serviceName, serviceVersion } = dependency;
  const repo = await Effect.runPromise(
    getServiceVersionRepo({
      key: { systemId: getInstanceSystemId(), serviceName, serviceVersion },
    }),
  );
  return repo.readReleaseApi(read, input);
}

/** Private owner-release binding for Instance-scoped reads and projection delivery. */
export class InstanceRouter extends WorkerEntrypoint<
  Cloudflare.Env,
  IOwnerRelease
> {
  readNamedAggregateApi(
    address: typeof NamedAggregateApiAddress.Type,
    method: string,
    input: unknown,
  ) {
    return readGrantedNamedAggregateApi(this.ctx.props, address, method, input);
  }

  readAggregateApi(
    props: typeof AggregateApiAddress.Type,
    method: string,
    input: unknown,
  ) {
    return readGrantedAggregateApi(this.ctx.props, props, method, input);
  }

  readExternalServiceApi(
    contractName: string,
    alias: string,
    method: string | IExternalInvocationRead,
    input: unknown,
  ) {
    return readGrantedServiceApi(
      this.ctx.props,
      contractName,
      alias,
      method,
      input,
    );
  }
}
