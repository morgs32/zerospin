import type { ICommandContinuationInput } from '@zerospin/core/contracts/buildCommandContinuation';
import type { IOwnerRelease } from '@zerospin/core/system/ownerReleaseDeployment';
import type { ISystemSpec } from '@zerospin/core/system/types';
import { makeZerospinError } from '@zerospin/error';
import * as Effect from 'effect/Effect';

import {
  callOwnerRelease,
  type ICommandContinuationCall,
} from './callOwnerRelease.js';
import { getEmittingSystemSpec } from './getEmittingSystemSpec.js';
import type { CommandContinuationResponseSchema } from './ownerOperationSchema.js';

type IOwnerOperationReply = typeof CommandContinuationResponseSchema.Type;

function matchesBranch(
  branch: { commandName: string; version: number } | undefined,
  reply: IOwnerOperationReply,
): boolean {
  if (branch === undefined) return reply === null;
  return (
    reply !== null &&
    reply.commandName === branch.commandName &&
    reply.contractVersion === branch.version
  );
}

function checkOwnerOperationReply(
  spec: ISystemSpec,
  release: IOwnerRelease,
  request: ICommandContinuationInput,
  reply: IOwnerOperationReply,
): boolean {
  const version =
    'aggregateName' in release
      ? release.aggregateVersion
      : release.serviceVersion;
  const owner =
    'aggregateName' in release
      ? spec.aggregates[release.aggregateName]
      : spec.services[release.serviceName];
  const declaration = owner?.releases[version];
  if (owner === undefined || declaration === undefined) return false;
  if (reply !== null) {
    const contract =
      owner.contractVersions[reply.commandName]?.[reply.contractVersion];
    if (
      declaration.contracts[reply.commandName] !== reply.contractVersion ||
      contract === undefined ||
      contract.external !== undefined ||
      contract.claimsJsonSchema !== null
    ) {
      return false;
    }
  }

  const { recorded, outcome } = request;
  const continuation = recorded.continuation;
  if (
    continuation === undefined ||
    continuation.ownerVersion !== version ||
    (reply !== null && reply.id !== continuation.id)
  ) {
    return false;
  }
  const { commandName, extension } = continuation.declaration;
  const sourceVersion = declaration.contracts[commandName];
  if (sourceVersion === undefined) return false;
  const operations = extension
    ? declaration.extensions?.[commandName]?.operations
    : owner.contractVersions[commandName]?.[sourceVersion]?.operations;
  const [destinationName, destinationVersion] =
    recorded.type === 'aggregate'
      ? [recorded.command.aggregateName, recorded.command.aggregateVersion]
      : [recorded.command.serviceName, recorded.command.serviceVersion];

  // The pinned emitting release resolves the native operation key. Verify its
  // selected branch against the portable source and exact destination facts.
  return (
    operations?.some(
      operation =>
        operation.operationName === 'command' &&
        operation.family === recorded.type &&
        operation.destinationName === destinationName &&
        operation.destinationVersion === destinationVersion &&
        operation.contractName === recorded.command.commandName &&
        operation.contractVersion === recorded.command.contractVersion &&
        matchesBranch(
          outcome.result._tag === 'Success'
            ? operation.onSuccess
            : operation.onFailure,
          reply,
        ),
    ) ?? false
  );
}

/** Map the ordinary command continuation on the emitting release and verify its declared branch. */
export const runOwnerOperation = Effect.fn('runOwnerOperation')(function* <
  E,
  R,
>(props: ICommandContinuationCall<E, R>) {
  const { release, request } = props;
  const spec = yield* getEmittingSystemSpec(release);
  const reply = yield* callOwnerRelease(props);
  if (!checkOwnerOperationReply(spec, release, request, reply)) {
    return yield* makeZerospinError('owner-operation-response-invalid');
  }
  return reply;
});
