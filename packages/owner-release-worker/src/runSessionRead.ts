import type { System } from '@zerospin/core/system/System';
import type { IZerospinError } from '@zerospin/error';
import { makeWorkerRpcEnvelope } from '@zerospin/system-worker/runWorkerInvocation/runWorkerInvocation';
import type { makePinnedReads } from '@zerospin/system-worker/SystemRepo/releaseUse/makePinnedReads';
import { authoredReleaseRepoRuntime } from '@zerospin/system-worker/workerConfiguration/workerConfiguration';
import * as Effect from 'effect/Effect';

/** Both activation and pinning can write to the catalog. Validate the complete request first. */
export async function runSessionRead<INPUT, RESULT, READ_ERROR>(props: {
  method: string;
  prepare: () => Promise<void>;
  pinnedReads: ReturnType<typeof makePinnedReads>;
  decode: Effect.Effect<INPUT, IZerospinError, System>;
  read: (input: INPUT) => Effect.Effect<RESULT, READ_ERROR, unknown>;
}) {
  const { method, prepare, pinnedReads, decode, read } = props;
  const { managedRuntime } = authoredReleaseRepoRuntime;
  const input = await managedRuntime.runPromise(Effect.result(decode));
  if (input._tag === 'Failure') {
    return managedRuntime.runPromise(
      makeWorkerRpcEnvelope(Effect.fail(input.failure)),
    );
  }
  // Prepare storage and the predecessor first, but keep freshness replay
  // inside the readiness pin and the Session's temporary-failure boundary.
  await prepare();
  return pinnedReads.run(method, () =>
    managedRuntime.runPromise(makeWorkerRpcEnvelope(read(input.success))),
  );
}
