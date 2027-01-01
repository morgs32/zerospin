import { getDeclaredOwnerRelease } from '@zerospin/core/system/getReleaseDependencies';
import type { IOwnerRelease } from '@zerospin/core/system/ownerReleaseDeployment';
import type { ISystemSpec } from '@zerospin/core/system/types';
import { getByKeyOrThrow } from '@zerospin/core/utils/getByKeyOrThrow';
import { readRpcEnvelope } from '@zerospin/core/utils/readRpcEnvelope';
import {
  ensureZerospinError,
  makeZerospinError,
  type IAnyError,
  type IZerospinErrorJson,
} from '@zerospin/error';
import { makeFn, type IRpcEnvelope } from '@zerospin/logger';
import { env } from 'cloudflare:workers';
import * as Effect from 'effect/Effect';

import type { IAgentCatalogSelection } from '../SystemRepo/getAcceptedSystemSpec/getAcceptedSystemSpec.js';
import { readExecutingSystemSpec } from '../workerConfiguration/workerConfiguration.js';

function readCatalogSystemSpec(
  lookup: () => Promise<IRpcEnvelope<ISystemSpec | null, IZerospinErrorJson>>,
) {
  return Effect.tryPromise({
    try: lookup,
    catch: error =>
      ensureZerospinError({
        code: 'zerospin-deployment-system-repo-unavailable',
        error,
        message: 'The Instance catalog lookup failed.',
      }),
  }).pipe(
    Effect.flatMap(readRpcEnvelope),
    Effect.mapError(error =>
      ensureZerospinError({ code: error.code, message: error.message, error }),
    ),
  );
}

type IExecutableOwner = {
  release: IOwnerRelease;
  aggregateId?: string | undefined;
};

/** Supply an Aggregate ID only for authenticated use. The catalog may initialize its subscriptions. */
export function findExecutableOwnerSpec(props: IExecutableOwner) {
  const { release, aggregateId } = props;
  return readCatalogSystemSpec(() =>
    env.SYSTEM_REPO.getByName('system').getExecutableOwnerSpec(
      release,
      aggregateId,
    ),
  );
}

/** Dispatch authority follows the current catalog, including when an old release remains listed. */
export const getCurrentAcceptedSystemSpec = Effect.fn(
  'getCurrentAcceptedSystemSpec',
)(function* () {
  const spec = yield* readCatalogSystemSpec(() =>
    env.SYSTEM_REPO.getByName('system').getAcceptedSystemSpec(),
  );
  if (spec === null) {
    return yield* makeZerospinError('system-spec-not-accepted');
  }
  return spec;
});

export const getAcceptedAgentSpec = Effect.fn('getAcceptedAgentSpec')(
  function* (selection: IAgentCatalogSelection) {
    const spec = yield* readCatalogSystemSpec(() =>
      env.SYSTEM_REPO.getByName('system').getAcceptedSystemSpec(selection),
    );
    if (spec === null) {
      return yield* makeZerospinError('command-admission-grant-invalid');
    }
    return spec;
  },
);

export const requireExecutableQueryRelease = Effect.fn(
  'requireExecutableQueryRelease',
)(function* (props: IExecutableOwner) {
  const { release } = props;
  const spec = yield* findExecutableOwnerSpec(props);
  if (spec !== null) return getDeclaredOwnerRelease(spec, release).declared;

  // Preserve the public query's distinction between an unknown owner and an unlisted version.
  const current = yield* readCatalogSystemSpec(() =>
    env.SYSTEM_REPO.getByName('system').getAcceptedSystemSpec(),
  );
  if ('aggregateName' in release) {
    yield* getByKeyOrThrow({
      record: current?.aggregates ?? {},
      key: release.aggregateName,
      recordKind: 'aggregates',
    });
  } else {
    yield* getByKeyOrThrow({
      record: current?.services ?? {},
      key: release.serviceName,
      recordKind: 'services',
    });
  }
  const version =
    'aggregateName' in release
      ? release.aggregateVersion
      : release.serviceVersion;
  return yield* makeZerospinError({
    code: 'listed versions-not-found',
    message: `No listed versions entry exists for key "${version}".`,
  });
});

/** Exact release selection resolves retained declarations even after retirement. */
export const getSystemSpec = makeFn('SystemWorker.getSystemSpec', {
  root: true,
})((
  systemId?: string,
  selection?: IOwnerRelease | { subscriber: IOwnerRelease },
): Effect.Effect<ISystemSpec, IAnyError> => {
  const issuer = env.ZEROSPIN_HOSTED_REGISTRATION;
  const subscription = selection !== undefined && 'subscriber' in selection;
  const release = subscription ? selection.subscriber : selection;
  if (
    issuer &&
    subscription &&
    (!systemId || systemId !== env.ZEROSPIN_SYSTEM_ID)
  ) {
    return Effect.fail(makeZerospinError('repo-system-id-mismatch'));
  }
  if (
    issuer ||
    env.ZEROSPIN_HOSTED_DEPLOYMENT_KEY ||
    release !== undefined ||
    (systemId !== undefined && env.ZEROSPIN_HOSTED_SERVICE_DISPATCH)
  ) {
    return readCatalogSystemSpec(() => {
      if (!issuer) {
        return env.SYSTEM_REPO.getByName('system').getAcceptedSystemSpec(
          release,
        );
      }
      const versionId = env.ZEROSPIN_VERSION_METADATA?.id ?? '';
      return subscription
        ? issuer.getAcceptedSystemSpec(versionId, selection.subscriber)
        : issuer.getAcceptedSystemSpec(versionId);
    }).pipe(
      Effect.flatMap(spec => {
        if (spec !== null) return Effect.succeed(spec);
        const owner =
          release === undefined
            ? ''
            : 'aggregateName' in release
              ? ` for ${release.aggregateName}@${release.aggregateVersion}`
              : ` for ${release.serviceName}@${release.serviceVersion}`;
        return Effect.fail(
          makeZerospinError({
            code: 'system-spec-not-accepted',
            message: `The Instance has no registered SystemSpec${owner}.`,
          }),
        );
      }),
    );
  }
  return Effect.try({
    try: readExecutingSystemSpec,
    catch: () =>
      makeZerospinError({
        code: 'system-runtime-system-spec-invalid',
        message: 'This Worker version has no valid SystemSpec.',
      }),
  });
});
