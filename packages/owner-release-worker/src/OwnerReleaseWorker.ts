import type { IAnyAggregateRelease } from '@zerospin/core/aggregate/types';
import { prepareCommandSettlement } from '@zerospin/core/contracts/buildCommandContinuation';
import { DownAdapterRefused } from '@zerospin/core/contracts/DownAdapterRefused';
import { makeReleaseSpec } from '@zerospin/core/declaration/makeReleaseSpec';
import type { IAnyServiceRelease } from '@zerospin/core/service/types';
import {
  OwnerReleaseSchema,
  RUN_OWNER_OPERATION_PATH,
  type IOwnerRelease,
  type IOwnerReleaseIdentity,
} from '@zerospin/core/system/ownerReleaseDeployment';
import type { ISystemConfig } from '@zerospin/core/system/types';
import { isZerospinError, makeZerospinError } from '@zerospin/error';
import { makeWorkerRpcEnvelope } from '@zerospin/system-worker/runWorkerInvocation/runWorkerInvocation';
import { getInstanceSystemId } from '@zerospin/system-worker/workerConfiguration/getInstanceSystemId';
import { deserialize, serialize } from 'capnweb';
import { env } from 'cloudflare:workers';
import * as Cause from 'effect/Cause';
import * as Effect from 'effect/Effect';
import * as Exit from 'effect/Exit';
import * as Schema from 'effect/Schema';
import { isEqual } from 'es-toolkit';

import type { IOwnerReleaseWorkerConfig } from './ownerReleaseRuntime.js';

type IAnsweringOwner = Omit<IOwnerReleaseIdentity, 'specHash'> & {
  specHash?: string;
};

const decodeRelease = Schema.decodeUnknownOption(OwnerReleaseSchema);
const decodeSettlementRequest = Schema.decodeUnknownSync(
  Schema.Struct({
    systemId: Schema.NonEmptyString,
    release: OwnerReleaseSchema,
    input: Schema.Unknown,
  }),
);

export function readOwnerReleaseIdentity(
  config: IOwnerReleaseWorkerConfig,
  expectedRelease: IOwnerRelease,
  systemId = getInstanceSystemId(),
): IAnsweringOwner | undefined {
  const { systemSpecHash } = config;
  const release = decodeRelease(Reflect.get(env, 'ZEROSPIN_OWNER_RELEASE'), {
    onExcessProperty: 'error',
  });
  const versionId = env.ZEROSPIN_VERSION_METADATA?.id;
  if (
    !systemId ||
    (!env.ZEROSPIN_HOSTED_REGISTRATION &&
      (!systemSpecHash || !/^[a-f0-9]{64}$/u.test(systemSpecHash))) ||
    release._tag === 'None' ||
    !versionId
  ) {
    return;
  }
  const actualRelease = release.value;
  const matches =
    'aggregateName' in expectedRelease
      ? 'aggregateName' in actualRelease &&
        actualRelease.aggregateName === expectedRelease.aggregateName &&
        actualRelease.aggregateVersion === expectedRelease.aggregateVersion
      : 'serviceName' in actualRelease &&
        actualRelease.serviceName === expectedRelease.serviceName &&
        actualRelease.serviceVersion === expectedRelease.serviceVersion;
  return matches
    ? {
        systemId,
        release: actualRelease,
        versionId,
        ...(systemSpecHash === undefined ? {} : { specHash: systemSpecHash }),
      }
    : undefined;
}

export function readOwnerReleaseDeclaration(
  identity: IAnsweringOwner,
  release: IAnyAggregateRelease | IAnyServiceRelease,
) {
  const deploymentId = Reflect.get(env, 'ZEROSPIN_DEPLOYMENT_ID');
  return {
    identity,
    releaseSpec: makeReleaseSpec(release),
    ...(typeof deploymentId === 'string' ? { deploymentId } : {}),
  };
}

export async function handleOwnerReleaseRequest(
  request: Request,
  identity: IAnsweringOwner | undefined,
  release: IAnyAggregateRelease | IAnyServiceRelease,
  runtime: ISystemConfig,
  prepareReplay: (request: Request, pathname: string) => Promise<Response>,
  builds?: ReadonlyMap<string, IAnyServiceRelease>,
): Promise<Response> {
  if (identity === undefined) {
    return Response.json(
      { code: 'owner-release-worker-identity-invalid' },
      { status: 503 },
    );
  }
  const { pathname } = new URL(request.url);
  if (request.method !== 'POST') return new Response(null, { status: 404 });
  if (pathname !== RUN_OWNER_OPERATION_PATH) {
    return prepareReplay(request, pathname);
  }
  let settlement: ReturnType<typeof decodeSettlementRequest>;
  try {
    settlement = decodeSettlementRequest(deserialize(await request.text()), {
      onExcessProperty: 'error',
    });
  } catch {
    return Response.json(
      { code: 'owner-operation-request-invalid' },
      { status: 400 },
    );
  }
  if (
    settlement.systemId !== identity.systemId ||
    !isEqual(settlement.release, identity.release)
  ) {
    return Response.json(
      { code: 'owner-release-worker-identity-invalid' },
      { status: 409 },
    );
  }
  const executionBuildId = request.headers.get('X-Zerospin-Execution-Build');
  const result = await runtime.managedRuntime.runPromise(
    makeWorkerRpcEnvelope(
      Effect.gen(function* () {
        const build =
          executionBuildId === null ? release : builds?.get(executionBuildId);
        if (build === undefined) {
          return yield* makeZerospinError(
            'service-execution-build-unavailable',
          );
        }
        const prepared = yield* prepareCommandSettlement(
          build,
          settlement.input,
        );
        if (builds && executionBuildId === null && prepared !== null) {
          return yield* makeZerospinError('service-execution-build-unassigned');
        }
        return prepared;
      }),
    ),
    { signal: request.signal },
  );
  return new Response(serialize(result));
}

export function encodeReplayPreparation(
  result: Exit.Exit<unknown, unknown>,
  failureCode: string,
): Response {
  if (Exit.isSuccess(result)) return new Response(serialize(result.value));

  const [reason] = result.cause.reasons;
  if (
    result.cause.reasons.length === 1 &&
    reason !== undefined &&
    Cause.isFailReason(reason)
  ) {
    if (reason.error === DownAdapterRefused) {
      return new Response(serialize({ _tag: 'Refused' }));
    }
    if (isZerospinError(reason.error)) {
      return Response.json({ code: reason.error.code }, { status: 422 });
    }
  }
  return Response.json({ code: failureCode }, { status: 500 });
}
