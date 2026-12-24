import type { IAnyAggregateRelease } from '@zerospin/core/aggregate/types';
import {
  buildCommandContinuation,
  CommandContinuationInputSchema,
} from '@zerospin/core/contracts/buildCommandContinuation';
import { DownAdapterRefused } from '@zerospin/core/contracts/DownAdapterRefused';
import { makeReleaseSpec } from '@zerospin/core/declaration/makeReleaseSpec';
import { provideReleaseLayer } from '@zerospin/core/execution/provideReleaseLayer';
import type { IAnyServiceRelease } from '@zerospin/core/service/types';
import {
  OwnerReleaseSchema,
  RUN_OWNER_OPERATION_PATH,
  type IOwnerRelease,
  type IOwnerReleaseIdentity,
} from '@zerospin/core/system/ownerReleaseDeployment';
import type { ISystemConfig } from '@zerospin/core/system/types';
import { isZerospinError } from '@zerospin/error';
import { upgradeActorSession } from '@zerospin/system-worker/ownerOperations/validateNativeActorSession';
import { runWorkerInvocation } from '@zerospin/system-worker/runWorkerInvocation/runWorkerInvocation';
import { getInstanceSystemId } from '@zerospin/system-worker/workerConfiguration/getInstanceSystemId';
import { deserialize, serialize } from 'capnweb';
import { env } from 'cloudflare:workers';
import * as Cause from 'effect/Cause';
import * as Exit from 'effect/Exit';
import * as Schema from 'effect/Schema';

import type { IOwnerReleaseWorkerConfig } from './ownerReleaseRuntime.js';

type IAnsweringOwner = Omit<IOwnerReleaseIdentity, 'specHash'> & {
  specHash?: string;
};

const decodeRelease = Schema.decodeUnknownOption(OwnerReleaseSchema);
const decodeCommandContinuation = Schema.decodeUnknownSync(
  CommandContinuationInputSchema,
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
  if (request.method === 'GET') return upgradeActorSession(request, identity);
  const { pathname } = new URL(request.url);
  if (request.method !== 'POST') return new Response(null, { status: 404 });
  if (pathname !== RUN_OWNER_OPERATION_PATH) {
    return prepareReplay(request, pathname);
  }
  if (builds !== undefined) {
    const buildId = request.headers.get('X-Zerospin-Execution-Build');
    const build = buildId === null ? undefined : builds.get(buildId);
    if (build === undefined) {
      return Response.json(
        { code: 'service-execution-build-unavailable' },
        { status: 409 },
      );
    }
    release = build;
  }
  let input: typeof CommandContinuationInputSchema.Type;
  try {
    input = decodeCommandContinuation(deserialize(await request.text()), {
      onExcessProperty: 'error',
    });
  } catch {
    return Response.json(
      { code: 'owner-operation-request-invalid' },
      { status: 400 },
    );
  }
  const result = await runtime.managedRuntime.runPromiseExit(
    runWorkerInvocation(
      provideReleaseLayer(release, buildCommandContinuation(release, input)),
    ),
    { signal: request.signal },
  );
  return Exit.isSuccess(result)
    ? new Response(serialize(result.value))
    : Response.json(
        { code: 'owner-operation-execution-failed' },
        { status: 422 },
      );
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
