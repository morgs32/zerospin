import {
  CommandOutcomeSchema,
  type ICommandOutcome,
} from '@zerospin/core/contracts/CommandOutcomeSchema';
import { readRpcEnvelope } from '@zerospin/core/utils/readRpcEnvelope';
import {
  encodeError,
  makeZerospinError,
  mapParseError,
  type IAnyError,
  type IZerospinErrorJson,
} from '@zerospin/error';
import * as Effect from 'effect/Effect';
import * as Schema from 'effect/Schema';
import { isEqual } from 'es-toolkit';

import { AggregateChain } from '../AggregateChain/AggregateChain.js';
import { getAggregateVersionRepo } from '../AggregateVersionRepo/getAggregateVersionRepo.js';
import { ServiceChain } from '../ServiceChain/ServiceChain.js';
import { getServiceVersionRepo } from '../ServiceVersionRepo/getServiceVersionRepo.js';

import type { ICommandDelivery } from './makeCommandDeliveryQueue.js';
import {
  aggregateCommandProducer,
  RecordedAdmissionSchema,
  serviceCommandProducer,
  type IProducerAcknowledgement,
  type IRecordedAdmissionBinding,
} from './recordedCommandProducer.js';

export type IRecordedCommandOutcome =
  | { outcome: ICommandOutcome }
  | { admissionFailure: IZerospinErrorJson };
type IAggregateChainDelivery = {
  source: { systemId: string; aggregateName: string; aggregateId: string };
  delivery: ICommandDelivery;
};
type IServiceChainDelivery = {
  source: { systemId: string; serviceName: string };
  delivery: ICommandDelivery;
};

/** Only the destination's decision for this exact operation can settle a refusal. */
const verifyRecordedAdmission = Effect.fn('verifyRecordedAdmission')(function* (
  reply: unknown,
  expected: IRecordedAdmissionBinding,
): Effect.fn.Return<
  | { progress: IProducerAcknowledgement }
  | { admissionFailure: IZerospinErrorJson },
  IAnyError
> {
  const decision = yield* Schema.decodeUnknownEffect(RecordedAdmissionSchema)(
    reply,
    { onExcessProperty: 'error' },
  ).pipe(
    mapParseError({
      code: 'command-delivery-admission-invalid',
      prefix: 'Invalid recorded command admission',
    }),
  );
  if (!('_tag' in decision)) return { progress: decision };
  const { _tag, diagnostic, ...binding } = decision;
  if (!isEqual(binding, expected)) {
    return yield* makeZerospinError('command-delivery-admission-invalid');
  }
  return {
    admissionFailure: yield* encodeError(makeZerospinError(diagnostic)),
  };
});

/*
 * The source Chain must associate the destination’s evaluated outcome with
 * the exact recorded operation before makeCommandDeliveryQueue can save it.
 *
 * 1. Check the echoed source position.
 * 2. Await execution on the addressed release.
 * 3. Match the command identity and return its outcome.
 */
const observeDestinationOutcome = Effect.fn('observeRecordedCommandOutcome')(
  function* (props: {
    systemId: string;
    delivery: ICommandDelivery;
    progress: IProducerAcknowledgement;
  }) {
    const { systemId, delivery, progress } = props;

    // 1 — Several operations from one command may address the same Chain.
    // The source index alone cannot distinguish them.
    const destinationIndex = progress.destinationIndex;
    if (
      !Number.isSafeInteger(destinationIndex) ||
      destinationIndex < 1 ||
      progress.acknowledgedSourceIndex !== delivery.sourceIndex ||
      progress.acknowledgedOperationIndex !== delivery.operationIndex
    ) {
      return yield* makeZerospinError('command-delivery-position-invalid');
    }
    const recorded = delivery.command;

    // 2 — Another release can replay the same position with a different result.
    // Read the original from the release frozen by the source operation.
    const evaluated =
      recorded.type === 'aggregate'
        ? yield* Effect.gen(function* () {
            const repo = yield* getAggregateVersionRepo({
              key: {
                systemId,
                aggregateName: recorded.command.aggregateName,
                aggregateId: recorded.command.aggregateId,
                aggregateVersion: recorded.command.aggregateVersion,
              },
            });
            return yield* Effect.promise(() =>
              repo.awaitEvaluatedCommand({ aggregateIndex: destinationIndex }),
            ).pipe(Effect.flatMap(readRpcEnvelope));
          })
        : yield* Effect.gen(function* () {
            const repo = yield* getServiceVersionRepo({
              key: {
                systemId,
                serviceName: recorded.command.serviceName,
                serviceVersion: recorded.command.serviceVersion,
              },
            });
            return yield* Effect.promise(() =>
              repo.awaitEvaluatedCommand({ serviceIndex: destinationIndex }),
            ).pipe(Effect.flatMap(readRpcEnvelope));
          });

    // 3 — An inconsistent response cannot release the destination queue.
    if (evaluated.id !== progress.id) {
      return yield* makeZerospinError('command-delivery-result-conflict');
    }
    const outcome = yield* Schema.decodeUnknownEffect(
      Schema.toType(CommandOutcomeSchema),
    )(evaluated.outcome).pipe(
      mapParseError({
        code: 'command-delivery-outcome-invalid',
        prefix: 'Invalid destination outcome',
      }),
    );
    return { outcome };
  },
);

export const admitRecordedCommandFromAggregateChain: (
  props: IAggregateChainDelivery,
) => Effect.Effect<IRecordedCommandOutcome, IAnyError | IZerospinErrorJson> =
  Effect.fn('admitRecordedCommandFromAggregateChain')(function* (
    props: IAggregateChainDelivery,
  ) {
    const { source, delivery } = props;
    const position = {
      sourceIndex: delivery.sourceIndex,
      operationIndex: delivery.operationIndex,
    };
    const recorded = delivery.command;
    if (recorded.type === 'aggregate') {
      const destination = {
        systemId: source.systemId,
        aggregateName: recorded.command.aggregateName,
        aggregateId: recorded.command.aggregateId,
      };
      const repo = yield* AggregateChain.getRepo({ key: destination });
      const reply = yield* Effect.promise(() =>
        repo.admitFromAggregateChain({
          source,
          position,
          command: recorded.command,
        }),
      ).pipe(Effect.flatMap(readRpcEnvelope));
      const admission = yield* verifyRecordedAdmission(reply, {
        destination,
        source: aggregateCommandProducer.address(source),
        position,
        command: recorded.command,
      });
      if ('admissionFailure' in admission) return admission;
      return yield* observeDestinationOutcome({
        systemId: source.systemId,
        delivery,
        progress: admission.progress,
      });
    }
    const destination = {
      systemId: source.systemId,
      serviceName: recorded.command.serviceName,
    };
    const repo = yield* ServiceChain.getRepo({ key: destination });
    const reply = yield* Effect.promise(() =>
      repo.admitFromAggregateChain({
        source,
        position,
        command: recorded.command,
      }),
    ).pipe(Effect.flatMap(readRpcEnvelope));
    const admission = yield* verifyRecordedAdmission(reply, {
      destination,
      source: aggregateCommandProducer.address(source),
      position,
      command: recorded.command,
    });
    if ('admissionFailure' in admission) return admission;
    return yield* observeDestinationOutcome({
      systemId: source.systemId,
      delivery,
      progress: admission.progress,
    });
  });

export const admitRecordedCommandFromServiceChain: (
  props: IServiceChainDelivery,
) => Effect.Effect<IRecordedCommandOutcome, IAnyError | IZerospinErrorJson> =
  Effect.fn('admitRecordedCommandFromServiceChain')(function* (
    props: IServiceChainDelivery,
  ) {
    const { source, delivery } = props;
    const position = {
      sourceIndex: delivery.sourceIndex,
      operationIndex: delivery.operationIndex,
    };
    const recorded = delivery.command;
    if (recorded.type === 'aggregate') {
      const destination = {
        systemId: source.systemId,
        aggregateName: recorded.command.aggregateName,
        aggregateId: recorded.command.aggregateId,
      };
      const repo = yield* AggregateChain.getRepo({ key: destination });
      const reply = yield* Effect.promise(() =>
        repo.admitFromServiceChain({
          source,
          position,
          command: recorded.command,
        }),
      ).pipe(Effect.flatMap(readRpcEnvelope));
      const admission = yield* verifyRecordedAdmission(reply, {
        destination,
        source: serviceCommandProducer.address(source),
        position,
        command: recorded.command,
      });
      if ('admissionFailure' in admission) return admission;
      return yield* observeDestinationOutcome({
        systemId: source.systemId,
        delivery,
        progress: admission.progress,
      });
    }
    const destination = {
      systemId: source.systemId,
      serviceName: recorded.command.serviceName,
    };
    const repo = yield* ServiceChain.getRepo({ key: destination });
    const reply = yield* Effect.promise(() =>
      repo.admitFromServiceChain({
        source,
        position,
        command: recorded.command,
      }),
    ).pipe(Effect.flatMap(readRpcEnvelope));
    const admission = yield* verifyRecordedAdmission(reply, {
      destination,
      source: serviceCommandProducer.address(source),
      position,
      command: recorded.command,
    });
    if ('admissionFailure' in admission) return admission;
    return yield* observeDestinationOutcome({
      systemId: source.systemId,
      delivery,
      progress: admission.progress,
    });
  });
