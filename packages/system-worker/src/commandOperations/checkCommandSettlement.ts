import {
  prepareCommandSettlement,
  type ICommandContinuationInput,
} from '@zerospin/core/contracts/buildCommandContinuation';
import { EncodedContinuationPayloadSchema } from '@zerospin/core/contracts/ContinuationPayloadSchema';
import {
  getOwnerReleaseBindingName,
  RUN_OWNER_OPERATION_PATH,
  type IOwnerRelease,
} from '@zerospin/core/system/ownerReleaseDeployment';
import { readRpcEnvelope } from '@zerospin/core/utils/readRpcEnvelope';
import {
  ensureZerospinError,
  makeZerospinError,
  mapParseError,
} from '@zerospin/error';
import { InternalRpcEnvelopeSchema } from '@zerospin/logger';
import { deserialize, serialize } from 'capnweb';
import { env } from 'cloudflare:workers';
import * as Effect from 'effect/Effect';
import * as Schema from 'effect/Schema';

import { isLocalRelease } from '../ownerOperations/bindReleaseRepoNamespace.js';
import { ownerReleaseFetch } from '../ownerOperations/ownerReleaseFetch.js';
import { getInstanceSystemId } from '../workerConfiguration/getInstanceSystemId.js';
import { readAuthoredWorkerConfig } from '../workerConfiguration/workerConfiguration.js';

/** Refine the wire values with the pinned release's authored codecs. */
export const checkCommandSettlement = Effect.fn('checkCommandSettlement')(
  function* (
    release: IOwnerRelease,
    input: ICommandContinuationInput,
    sourceIndex?: number,
  ) {
    const binding = getOwnerReleaseBindingName(release);
    const aggregate = 'aggregateName' in release;
    // A Service patch can change authored codecs. Validate the frozen input
    // with the build that executed the source at this position.
    let executionBuildId: string | undefined;
    if (
      !aggregate &&
      sourceIndex !== undefined &&
      Reflect.get(env, 'ZEROSPIN_HOSTED_SERVICE_BUILDS') === true
    ) {
      const catalog = env.SYSTEM_REPO.getByName('system');
      const assigned = yield* Effect.promise(() =>
        catalog.getServiceExecutionBuild({
          ...release,
          serviceIndex: sourceIndex,
        }),
      ).pipe(Effect.flatMap(readRpcEnvelope));
      if (assigned === null) {
        const accepted = yield* Effect.promise(() =>
          catalog.readAcceptedServiceBuild(release),
        ).pipe(Effect.flatMap(readRpcEnvelope));
        if (accepted !== null) {
          return yield* makeZerospinError('service-execution-build-unassigned');
        }
      } else {
        executionBuildId = assigned;
      }
    }
    if (
      executionBuildId === undefined &&
      isLocalRelease(
        aggregate ? 'AGGREGATE_VERSION_REPO' : 'SERVICE_VERSION_REPO',
        binding,
      )
    ) {
      const system = readAuthoredWorkerConfig()?.system;
      const authored = aggregate
        ? system?.aggregates[release.aggregateName]?.releases[
            release.aggregateVersion
          ]
        : system?.services[release.serviceName]?.releases[
            release.serviceVersion
          ];
      if (authored === undefined) {
        return yield* makeZerospinError(
          'command-admission-release-unavailable',
        );
      }
      return yield* prepareCommandSettlement(authored, input);
    }
    const headers = new Headers();
    if (executionBuildId !== undefined) {
      headers.set('X-Zerospin-Execution-Build', executionBuildId);
    }
    const remote = ownerReleaseFetch(env, release, headers);
    if (!remote) {
      return yield* makeZerospinError('command-admission-release-unavailable');
    }
    // The hosted Instance router forwards this private POST to the same release
    // that checks the settlement through a direct owner binding.
    const reply = yield* Effect.tryPromise({
      try: async signal => {
        const response = await remote.fetch(
          new Request(
            new URL(RUN_OWNER_OPERATION_PATH, 'https://owner-release.internal'),
            {
              method: 'POST',
              headers,
              body: serialize({
                systemId: getInstanceSystemId(),
                release,
                input,
              }),
              signal,
            },
          ),
        );
        if (!response.ok)
          throw new Error(`Owner settlement returned ${response.status}`);
        return deserialize(await response.text());
      },
      catch: error =>
        ensureZerospinError({
          code: 'command-admission-release-unavailable',
          error,
        }),
    }).pipe(
      Effect.timeoutOrElse({
        duration: '30 seconds',
        orElse: () =>
          Effect.fail(
            makeZerospinError('command-admission-release-unavailable'),
          ),
      }),
    );
    const envelope = yield* Schema.decodeUnknownEffect(
      InternalRpcEnvelopeSchema,
    )(reply, {
      onExcessProperty: 'error',
    }).pipe(
      mapParseError({
        code: 'rpc-envelope-invalid',
        prefix: 'Invalid owner settlement reply',
      }),
    );
    const prepared = yield* readRpcEnvelope(envelope);
    return yield* Schema.decodeUnknownEffect(
      Schema.NullOr(EncodedContinuationPayloadSchema),
    )(prepared, { onExcessProperty: 'error' }).pipe(
      mapParseError({
        code: 'command-continuation-payload-invalid',
        prefix: 'Invalid encoded command settlement',
      }),
    );
  },
);
