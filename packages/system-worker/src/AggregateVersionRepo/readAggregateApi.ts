import type { IAggregateApiRead } from '@zerospin/core/contracts/aggregateApiDependencies';
import { getDeclaredOwnerRelease } from '@zerospin/core/system/getReleaseDependencies';
import type { IOwnerRelease } from '@zerospin/core/system/ownerReleaseDeployment';
import { NamedAggregateApiAddress } from '@zerospin/core/systemApi/IReleaseApiGatewayRpc';
import type { IReleaseApiMethods } from '@zerospin/core/systemApi/IReleaseApiRpc';
import {
  ensureZerospinError,
  makeZerospinError,
  prettyUnknownFailure,
} from '@zerospin/error';
import { env } from 'cloudflare:workers';
import * as Effect from 'effect/Effect';
import * as Schema from 'effect/Schema';

import { getEmittingSystemSpec } from '../ownerOperations/getEmittingSystemSpec.js';
import { getInstanceSystemId } from '../workerConfiguration/getInstanceSystemId.js';

import { getAggregateVersionRepo } from './getAggregateVersionRepo.js';

/** An alias belongs to one callback on the bound release, including when colocated. */
export async function openNamedAggregateApi(
  release: IOwnerRelease,
  address: typeof NamedAggregateApiAddress.Type,
) {
  const {
    caller,
    actorName,
    callback,
    alias,
    aggregateId,
    aggregateName,
    aggregateVersion,
  } = Schema.decodeUnknownSync(NamedAggregateApiAddress)(address, {
    onExcessProperty: 'error',
  });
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
  if (!methods?.length) {
    throw new Error('Named Aggregate API has no declared methods');
  }
  const repo = await Effect.runPromise(
    getAggregateVersionRepo({
      key: { ...provider, systemId: getInstanceSystemId(), aggregateId },
    }),
  );
  return await repo.getReleaseApi(methods, 'finalized');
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
      try: async () => {
        const address = {
          caller,
          actorName,
          callback: 'sessionAccess',
          alias,
          aggregateId,
          aggregateName: release.name,
          aggregateVersion: release.version,
        } as const;
        using api: Disposable & IReleaseApiMethods = env.INSTANCE_ROUTER
          ? await env.INSTANCE_ROUTER.getNamedAggregateApi(address)
          : await openNamedAggregateApi(caller, address);
        return await api[method]!(input);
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
