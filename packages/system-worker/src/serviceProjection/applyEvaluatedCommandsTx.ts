import { makeTx } from '@zerospin/core/drizzle/make/makeTx';
import type { ITx } from '@zerospin/core/drizzle/types';
import type { IAnyServiceRelease } from '@zerospin/core/service/types';
import { resolveServiceActorVersion } from '@zerospin/core/serviceActor/getServiceActorVersion';
import { serviceResolutionClaims } from '@zerospin/core/serviceSession/serviceResolutionClaims';
import * as Effect from 'effect/Effect';

import { matchesProjection } from '../projection/actorProjection.js';
import type { IServiceProjectionKey } from '../ServiceActorVersionChain/serviceActorVersionChainName.js';
import type { IEvaluatedServiceCommand } from '../ServiceVersionChain/evaluatedServiceCommand.js';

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
    key: IServiceProjectionKey;
  },
) {
  const { serviceRelease, key } = props;
  const actor = yield* resolveServiceActorVersion(
    { [serviceRelease.version]: serviceRelease },
    key,
  );
  yield* applyServiceProjectionCommandsTx(tx, {
    ...props,
    readResources: () =>
      readServiceResources(tx, serviceRelease, actor, key.projection),
    publish: (output, command) =>
      Effect.gen(function* () {
        const { kind } = command;
        const ownsResolution =
          kind === 'actor' &&
          command.origin === 'session' &&
          command.serviceVersion === key.serviceVersion &&
          command.actorName === key.actorName &&
          command.actorVersion === key.actorVersion &&
          matchesProjection(key.projection, command.claims.identity);
        const failure =
          ownsResolution && command.outcome.result._tag === 'Failure'
            ? command.outcome.result.failure
            : null;
        const encoded =
          yield* serviceProjectionDbConfig.tables.exposedCommandOutbox
            .encodeRow({
              ...output,
              commandResolution:
                ownsResolution && kind === 'actor'
                  ? {
                      nodeId: command.nodeId,
                      pushIndex: command.pushIndex,
                      sessionName: command.sessionName,
                      claims: serviceResolutionClaims(command.claims),
                      failure,
                    }
                  : null,
            })
            .pipe(Effect.orDie);
        tx.insert(serviceProjectionDbConfig.schema.exposedCommandOutbox)
          .values(encoded)
          .run();
      }),
  });
});
