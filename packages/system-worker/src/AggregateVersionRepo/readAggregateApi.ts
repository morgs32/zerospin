import type { IAggregateApiRead } from '@zerospin/core/contracts/aggregateApiDependencies';
import { getDeclaredOwnerRelease } from '@zerospin/core/system/getReleaseDependencies';
import {
  OwnerReleaseSchema,
  type IOwnerRelease,
} from '@zerospin/core/system/ownerReleaseDeployment';
import { NamedAggregateApiAddress } from '@zerospin/core/systemApi/IReleaseApiGatewayRpc';
import {
  ensureZerospinError,
  makeZerospinError,
  mapParseError,
  prettyUnknownFailure,
} from '@zerospin/error';
import { env } from 'cloudflare:workers';
import * as Effect from 'effect/Effect';
import * as Schema from 'effect/Schema';

import { getEmittingSystemSpec } from '../ownerOperations/getEmittingSystemSpec.js';
import { getInstanceSystemId } from '../workerConfiguration/getInstanceSystemId.js';

import { getAggregateVersionRepo } from './getAggregateVersionRepo.js';

const NamedAggregateApiRead = Schema.Struct({
  release: OwnerReleaseSchema,
  address: NamedAggregateApiAddress,
  method: Schema.NonEmptyString,
});

/** An alias belongs to one callback on the bound release, including when colocated. */
export async function readGrantedNamedAggregateApi(
  source: IOwnerRelease,
  address: typeof NamedAggregateApiAddress.Type,
  method: string,
  input: unknown,
) {
  const { release, address: selection } = Effect.runSync(
    Schema.decodeUnknownEffect(NamedAggregateApiRead)(
      { release: source, address, method },
      { onExcessProperty: 'error' },
    ).pipe(
      mapParseError({
        code: 'release-api-address-invalid',
        prefix: 'Invalid named Aggregate API read',
      }),
    ),
  );
  const {
    caller,
    actorName,
    callback,
    alias,
    aggregateId,
    aggregateName,
    aggregateVersion,
  } = selection;
  if (
    !('aggregateName' in release) ||
    release.aggregateName !== caller.aggregateName ||
    release.aggregateVersion !== caller.aggregateVersion
  ) {
    throw new Error(
      'Named Aggregate API caller does not match the bound release',
    );
  }
  const spec = await Effect.runPromise(getEmittingSystemSpec(release));
  const { owner, declared } = getDeclaredOwnerRelease(spec, release);
  const actorVersion = declared.actors[actorName];
  const actor =
    actorVersion === undefined
      ? undefined
      : owner.actorVersions[actorName]?.[actorVersion];
  const provider = actor?.[callback]?.aggregateApis[alias];
  if (
    provider?.aggregateName !== aggregateName ||
    provider.aggregateVersion !== aggregateVersion
  ) {
    throw new Error('Named Aggregate API read not granted to this callback');
  }
  const methods = getDeclaredOwnerRelease(spec, provider).declared.apiMethods;
  if (!methods?.includes(method)) {
    throw new Error('Named Aggregate API read not granted to this callback');
  }
  const repo = await Effect.runPromise(
    getAggregateVersionRepo({
      key: { ...provider, systemId: getInstanceSystemId(), aggregateId },
    }),
  );
  const { result } = await repo.readReleaseApi(method, input, 'finalized');
  return { result };
}

export function readAggregateApi(props: {
  aggregateName: string;
  aggregateVersion: number;
  actorName: string;
}): IAggregateApiRead {
  const { aggregateName, aggregateVersion, actorName } = props;
  const caller = { aggregateName, aggregateVersion };
  return (alias, release, aggregateId, method, input) =>
    Effect.tryPromise({
      try: () => {
        const address = {
          caller,
          actorName,
          callback: 'sessionAccess',
          alias,
          aggregateId,
          aggregateName: release.name,
          aggregateVersion: release.version,
        } as const;
        return env.INSTANCE_ROUTER
          ? env.INSTANCE_ROUTER.readNamedAggregateApi(address, method, input)
          : readGrantedNamedAggregateApi(caller, address, method, input);
      },
      catch: cause =>
        makeZerospinError({
          code: 'aggregate-api-read-failed',
          cause: prettyUnknownFailure(cause),
        }),
    }).pipe(
      Effect.flatMap(({ result }) =>
        result._tag === 'Failure'
          ? Effect.fail(
              ensureZerospinError({
                code: 'aggregate-api-read-failed',
                error: result.failure,
              }),
            )
          : Effect.succeed(result.success),
      ),
    );
}
