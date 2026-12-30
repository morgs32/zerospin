import { makeZerospinError } from '@zerospin/error';
import { decodeSync, makeShapeCodecs } from '@zerospin/shapes';
import * as Effect from 'effect/Effect';

import { executeExternalRequest } from '../../contracts/externalExecution/executeExternalRequest.ts';
import type { IServiceApiRead } from '../../contracts/serviceApiDependencies.ts';
import type { makeOwnerReleaseLayerProvider } from '../../execution/provideReleaseLayer.ts';

import type { IHarnessWork } from './executionTypes.ts';
import { harnessAddress } from './harnessAddress.ts';

/** Run the request against the emitting release's frozen input. */
export const runHarnessExternal = Effect.fn('systemHarness.runExternal')(
  function* (props: {
    work: Extract<IHarnessWork, { kind: 'external' }>;
    readServiceApi: IServiceApiRead;
    provideReleaseLayer: ReturnType<typeof makeOwnerReleaseLayerProvider>;
  }) {
    const { work, provideReleaseLayer, readServiceApi } = props;
    const payload = yield* decodeSync(
      makeShapeCodecs(work.contract.payload).portableCompleteCodec,
      work.payload,
      { onExcessProperty: 'error' },
    ).pipe(
      Effect.mapError(() => makeZerospinError('external-payload-invalid')),
    );
    return yield* provideReleaseLayer(
      work.store.release,
      executeExternalRequest({
        address: harnessAddress(work.store),
        external: work.contract.external,
        payload,
        readServiceApi,
      }),
    );
  },
);
