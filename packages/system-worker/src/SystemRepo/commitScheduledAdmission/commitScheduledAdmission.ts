import type { IOwnerRelease } from '@zerospin/core/system/ownerReleaseDeployment';
import type { ISystemSpec } from '@zerospin/core/system/types';
import { readRpcEnvelope } from '@zerospin/core/utils/readRpcEnvelope';
import { ensureZerospinError, type IZerospinErrorJson } from '@zerospin/error';
import type { IRpcEnvelope } from '@zerospin/logger';
import { env, RpcTarget } from 'cloudflare:workers';
import * as Effect from 'effect/Effect';

import { makeWorkerRpcEnvelope } from '../../runWorkerInvocation/runWorkerInvocation.js';
import { runWorkerPromise } from '../../workerConfiguration/workerConfiguration.js';

/** An already activated Chain exposes just the synchronous append to the catalog. */
export class ScheduledAdmissionCommit<A> extends RpcTarget {
  readonly #append: (
    spec: ISystemSpec,
  ) => Promise<IRpcEnvelope<A, IZerospinErrorJson>>;

  constructor(
    append: (spec: ISystemSpec) => Promise<IRpcEnvelope<A, IZerospinErrorJson>>,
  ) {
    super();
    this.#append = append;
  }

  commit(spec: ISystemSpec) {
    return this.#append(spec);
  }
}

export function commitScheduledAdmission<A>(
  release: IOwnerRelease,
  append: (spec: ISystemSpec) => Effect.Effect<A, unknown>,
) {
  return Effect.promise(() =>
    env.SYSTEM_REPO.getByName('system').commitScheduledAdmission<A>(
      release,
      new ScheduledAdmissionCommit<A>(spec =>
        runWorkerPromise(
          append(spec).pipe(
            Effect.mapError(error =>
              ensureZerospinError({
                code: 'scheduled-command-admission-failed',
                error,
              }),
            ),
            makeWorkerRpcEnvelope,
          ),
        ),
      ),
    ),
  ).pipe(Effect.flatMap(envelope => readRpcEnvelope(envelope)));
}
