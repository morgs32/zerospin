import type { IEvaluatedServiceCommand } from '@zerospin/core/contracts/evaluatedServiceCommand';
import { makeTx } from '@zerospin/core/drizzle/make/makeTx';
import type { ITx } from '@zerospin/core/drizzle/types';
import type { IAnyServiceRelease } from '@zerospin/core/service/types';
import { resolveServiceActorVersion } from '@zerospin/core/serviceActor/getServiceActorVersion';
import * as Effect from 'effect/Effect';

import { serviceCommandResolution } from '../actorVersionHistory/commandResolution.js';
import { encodePendingResolution } from '../actorVersionHistory/resolutionStorage.js';
import { runEvaluatedCommandHook } from '../projection/runEvaluatedCommandHook.js';
import type { IServiceActorVersionKey } from '../ServiceActorExposedArchive/serviceActorArchive.js';

import { applyServiceProjectionCommandsTx } from './applyServiceProjectionCommandsTx.js';
import { readServiceResources } from './readServiceResources.js';
import { serviceProjectionDbConfig } from './serviceProjectionDbConfig.js';

/** Bind actor selection and private ownership to the shared synchronous Service projection commit. */
export const applyEvaluatedCommandsTx = makeTx(
  'ServiceProjection.applyEvaluatedCommandsTx',
)(function* (
  tx: ITx,
  props: {
    rows: readonly IEvaluatedServiceCommand[];
    serviceRelease: IAnyServiceRelease;
    key: IServiceActorVersionKey;
  },
) {
  const { serviceRelease, key } = props;
  const actor = yield* resolveServiceActorVersion(
    { [serviceRelease.version]: serviceRelease },
    key,
  );
  yield* applyServiceProjectionCommandsTx(tx, {
    ...props,
    observe: command =>
      runEvaluatedCommandHook({
        tx,
        release: serviceRelease,
        actor,
        command,
        identity: key.identity,
      }).pipe(Effect.map(result => result._tag === 'Authorized')),
    readResources: () =>
      readServiceResources(tx, serviceRelease, actor, key.identity),
    publish: (output, command) =>
      Effect.gen(function* () {
        const encoded =
          yield* serviceProjectionDbConfig.tables.exposedCommandOutbox
            .encodeRow({
              ...output,
              ...encodePendingResolution(
                serviceCommandResolution({ key, command }),
              ),
            })
            .pipe(Effect.orDie);
        tx.insert(serviceProjectionDbConfig.schema.exposedCommandOutbox)
          .values(encoded)
          .run();
      }),
  });
});
