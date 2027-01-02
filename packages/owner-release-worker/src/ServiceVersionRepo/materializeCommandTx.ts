import { runOwnerEvaluatedCommandHook } from '@zerospin/core/commandSchedule/runOwnerEvaluatedCommandHook';
import type { IEvaluatedServiceCommand } from '@zerospin/core/contracts/evaluatedServiceCommand';
import { makeTx } from '@zerospin/core/drizzle/make/makeTx';
import type { IDb, IResourceDbConfig, ITx } from '@zerospin/core/drizzle/types';
import { provideReleaseLayer } from '@zerospin/core/execution/provideReleaseLayer';
import type { IAnyModels } from '@zerospin/core/models/types';
import type { IAnyServiceRelease } from '@zerospin/core/service/types';
import {
  encodeError,
  makeZerospinError,
  type IAnyError,
} from '@zerospin/error';
import type { IRecoveryRegistry } from '@zerospin/system-worker/makeRecoveryRegistry/makeRecoveryRegistry';
import { captureSelectionChanges } from '@zerospin/system-worker/makeSelectionFanoutQueue/captureSelectionChanges';
import type { IServiceCommandOccurrence } from '@zerospin/system-worker/ServiceChain/types';
import type { IPreparedServiceReplayInput } from '@zerospin/system-worker/serviceReplayAdapter/prepareServiceReplaySource';
import type { serviceVersionRepoDbConfig } from '@zerospin/system-worker/ServiceVersionRepo/serviceVersionRepoDbConfig';
import * as Effect from 'effect/Effect';

import { executeServiceOccurrence } from './utils/executeServiceOccurrence.js';
import { makeEvaluatedServiceCommand } from './utils/makeEvaluatedServiceCommand.js';
import { readServiceOccurrenceTx } from './utils/readServiceOccurrenceTx.js';
import type { IPreparedReceivingServiceFacts } from './utils/resolveServiceExecution.js';
import { restoreEvaluatedCommandTx } from './utils/restoreEvaluatedCommandTx.js';
import { retainEvaluatedCommandTx } from './utils/retainEvaluatedCommandTx.js';

/**
 * ServiceVersionRepo commits resource writes, the materialization head and
 * the complete pending ServiceVersionChain publication in one transaction.
 *
 * 1. Verify the next position and recover retained output.
 * 2. Determine the release-local result.
 * 3. Retain publication with progress.
 */
const materialize = makeTx('ServiceVersionRepo.materializeCommandTx')(
  function* (
    tx: ITx<
      IResourceDbConfig<IAnyModels, typeof serviceVersionRepoDbConfig.tables>
    >,
    props: {
      row: IServiceCommandOccurrence;
      serviceRelease: IAnyServiceRelease;
      captureActorDiscoveries?:
        | ((
            tx: Pick<IDb, '_'>,
            through: number,
            operations: readonly { operationName: string }[],
          ) => Effect.Effect<void, IAnyError>)
        | undefined;

      key: { systemId: string; serviceName: string; serviceVersion: number };
    } & (
      | {
          mode: 'original';
          originalActorClaims?: Readonly<Record<string, unknown>> | undefined;
          retainedCommand?: never;
          preparedReplayInput?: never;
          preparedReceivingFacts?: never;
        }
      | {
          mode: 'replay';
          originalActorClaims?: never;
          retainedCommand: IEvaluatedServiceCommand | null;
          preparedReplayInput?: IPreparedServiceReplayInput | undefined;
          preparedReceivingFacts?: IPreparedReceivingServiceFacts | undefined;
        }
    ),
  ) {
    const { row, serviceRelease, key, mode, retainedCommand } = props;

    // 1 — Reconstruction applies only saved model operations at the recorded
    // time. Re-evaluating could produce a different result or repeat work.
    const occurrence = yield* readServiceOccurrenceTx(tx, row, key, mode);
    if (occurrence === undefined) return;
    if (mode === 'replay' && retainedCommand !== null) {
      const restored = yield* restoreEvaluatedCommandTx(tx, {
        occurrence,
        serviceRelease,
        retainedCommand,
      });
      if (props.captureActorDiscoveries) {
        yield* props.captureActorDiscoveries(
          tx,
          restored.serviceIndex,
          restored.operations,
        );
      }
      yield* runOwnerEvaluatedCommandHook(tx, {
        serviceRelease,
        command: restored,
      });
      return restored;
    }

    const denied =
      row.origin !== 'subscription' &&
      row.actorAccess?._tag === 'ActorAccessDenied';
    if (
      mode === 'replay' &&
      denied !== (props.preparedReplayInput?._tag === 'Denied')
    ) {
      return yield* makeZerospinError('service-replay-prepared-input-invalid');
    }
    if (denied) {
      const failure =
        row.outcome?._tag === 'Failure'
          ? row.outcome.failure
          : yield* encodeError(makeZerospinError('actor-access-denied'));
      const command = yield* makeEvaluatedServiceCommand(occurrence, {
        kind: 'failure',
        failure,
      });
      yield* runOwnerEvaluatedCommandHook(tx, { serviceRelease, command });
      return yield* retainEvaluatedCommandTx(tx, command);
    }

    // 2 — The evaluation savepoint can roll back a refusal while the outer
    // transaction retains the failure and advances through this position.
    const retainChanges = yield* captureSelectionChanges({
      tx,
      release: serviceRelease,
      sourceIndex: row.serviceIndex,
    });
    const execution = yield* executeServiceOccurrence(
      tx,
      occurrence,
      serviceRelease,
      mode,
      props.preparedReplayInput,
      props.originalActorClaims,
      props.preparedReceivingFacts,
    );

    // 3 — An advanced cursor without the complete evaluated command would
    // leave no way to publish after a restart.
    const command = yield* makeEvaluatedServiceCommand(occurrence, execution);
    yield* retainChanges;
    if (props.captureActorDiscoveries) {
      yield* props.captureActorDiscoveries(
        tx,
        command.serviceIndex,
        command.operations,
      );
    }
    yield* runOwnerEvaluatedCommandHook(tx, { serviceRelease, command });
    return yield* retainEvaluatedCommandTx(tx, command);
  },
);

export function materializeCommandTx(
  db: Parameters<typeof materialize>[0],
  props: Parameters<typeof materialize>[1] & {
    commitWithRecovery: IRecoveryRegistry['commitWithRecovery'];
  },
) {
  if (
    props.mode === 'original' &&
    'claims' in props.row &&
    !props.row.actorAccess
  ) {
    return Effect.fail(makeZerospinError('session-access-unavailable'));
  }
  const program = props.commitWithRecovery(materialize(db, props));
  // Private updates use only the retained projection and release-local tables.
  if (
    props.row.origin === 'subscription' ||
    props.row.actorAccess?._tag === 'ActorAccessDenied' ||
    props.row.payload === null ||
    (props.mode === 'replay' && props.retainedCommand !== null)
  ) {
    return program;
  }
  return provideReleaseLayer(props.serviceRelease, program);
}
