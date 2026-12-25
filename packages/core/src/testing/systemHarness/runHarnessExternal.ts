import { makeZerospinError, type IAnyError } from '@zerospin/error';
import { decodeSync, makeShapeCodecs } from '@zerospin/shapes';
import * as Effect from 'effect/Effect';

import { buildExternalContinuation } from '../../contracts/externalExecution/buildExternalContinuation.ts';
import { executeExternalRequest } from '../../contracts/externalExecution/executeExternalRequest.ts';
import type { IServiceApiRead } from '../../contracts/serviceApiDependencies.ts';
import type { makeOwnerReleaseLayerProvider } from '../../execution/provideReleaseLayer.ts';

import type { IHarnessWork } from './executionTypes.ts';
import type { IHarnessExecutor } from './makeHarnessExecutor.ts';

/** Run the real request and execute the ordinary continuation from its recorded observation. */
export const runHarnessExternal = Effect.fn('systemHarness.runExternal')(
  function* (props: {
    work: Extract<IHarnessWork, { kind: 'external' }>;
    executor: IHarnessExecutor;
    readServiceApi: IServiceApiRead;
    countExecution: (invocation: string) => Effect.Effect<void, IAnyError>;
    provideReleaseLayer: ReturnType<typeof makeOwnerReleaseLayerProvider>;
  }) {
    const { work, executor, countExecution, provideReleaseLayer } = props;
    yield* countExecution(work.contract.commandName);
    const payload = yield* decodeSync(
      makeShapeCodecs(work.contract.payload).portableCompleteCodec,
      work.payload,
      { onExcessProperty: 'error' },
    ).pipe(
      Effect.mapError(() => makeZerospinError('external-payload-invalid')),
    );
    const address =
      work.store.kind === 'aggregate'
        ? {
            aggregateName: work.store.release.name,
            aggregateId: work.store.aggregateId,
          }
        : { serviceName: work.store.release.name };
    const externalOutcome = yield* provideReleaseLayer(
      work.store.release,
      executeExternalRequest({
        address,
        external: work.contract.external,
        payload,
        readServiceApi: props.readServiceApi,
      }),
    );
    const continuation = yield* buildExternalContinuation(work.store.release, {
      externalContractName: work.contract.commandName,
      externalContractVersion: work.contract.version,
      payload: work.payload,
      externalOutcome,
    });
    return yield* executor.executeContinuation(work.store, {
      ...continuation,
      kind: 'continuation',
      origin: 'external',
      branch: externalOutcome._tag === 'Success' ? 'onSuccess' : 'onFailure',
      externalOrigin: work.externalOrigin,
      id: executor.assignCommandId(address),
    });
  },
);
