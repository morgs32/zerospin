import type { ICommandContinuationInput } from '@zerospin/core/contracts/buildCommandContinuation';
import {
  getOwnerReleaseBindingName,
  RUN_OWNER_OPERATION_PATH,
  type IOwnerRelease,
} from '@zerospin/core/system/ownerReleaseDeployment';
import { makeZerospinError, mapParseError } from '@zerospin/error';
import { deserialize, serialize } from 'capnweb';
import * as Effect from 'effect/Effect';
import * as Schema from 'effect/Schema';

import {
  acquireHostedOwner,
  finishOwnerCall,
  isOwnerReleaseFetcher,
} from './hostedInstanceRouting.js';
import { CommandContinuationResponseSchema } from './ownerOperationSchema.js';

export type ICommandContinuationCall<E, R> = {
  env: object;
  release: IOwnerRelease;
  request: ICommandContinuationInput;
  executionBuildId?: string;
  local: Effect.Effect<typeof CommandContinuationResponseSchema.Type, E, R>;
};

/** Call the ordinary command-continuation mapper on its release, locally or through the owner binding. */
export const callOwnerRelease = Effect.fn('callOwnerRelease')(function* <E, R>(
  props: ICommandContinuationCall<E, R>,
) {
  const { env, release, request, local } = props;
  const name = getOwnerReleaseBindingName(release);
  const hosted: unknown =
    'serviceName' in release
      ? Reflect.get(env, 'ZEROSPIN_HOSTED_SERVICE_DISPATCH')
      : undefined;
  const routed = yield* acquireHostedOwner(release);
  const binding: unknown = routed ?? hosted ?? Reflect.get(env, name);
  const localRepoBinding =
    'aggregateName' in release
      ? 'AGGREGATE_VERSION_REPO'
      : 'SERVICE_VERSION_REPO';
  if (
    binding === undefined &&
    props.executionBuildId === undefined &&
    Reflect.get(env, localRepoBinding) !== undefined
  ) {
    return local;
  }
  if (!isOwnerReleaseFetcher(binding)) {
    return yield* makeZerospinError('owner-operation-binding-unavailable');
  }
  const call = Effect.tryPromise({
    try: async signal => {
      const headers = new Headers();
      if (props.executionBuildId !== undefined) {
        headers.set('X-Zerospin-Execution-Build', props.executionBuildId);
      }
      if (hosted && 'serviceName' in release) {
        headers.set('X-Zerospin-Service-Name', release.serviceName);
        headers.set(
          'X-Zerospin-Service-Version',
          String(release.serviceVersion),
        );
      }
      const result: Response = await binding.fetch(
        new Request(
          new URL(RUN_OWNER_OPERATION_PATH, 'https://owner-release.internal'),
          {
            method: 'POST',
            body: serialize(request),
            signal: routed ? null : signal,
            headers,
          },
        ),
      );
      if (!result.ok) {
        throw new Error('Owner operation returned ' + result.status);
      }
      return deserialize(await result.text());
    },
    catch: cause =>
      makeZerospinError({
        code: 'owner-operation-call-failed',
        message: String(cause),
      }),
  });
  const result = yield* call.pipe(
    Effect.timeoutOrElse({
      duration: '30 seconds',
      orElse: () =>
        Effect.fail(makeZerospinError('owner-operation-call-timeout')),
    }),
  );
  const decoded = yield* Schema.decodeUnknownEffect(
    CommandContinuationResponseSchema,
  )(result, { onExcessProperty: 'error' }).pipe(
    mapParseError({
      code: 'owner-operation-response-invalid',
      prefix: 'Invalid owner operation response',
    }),
  );
  return Effect.succeed(decoded);
}, finishOwnerCall);
