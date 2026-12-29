import { type ICommandOutcome } from '@zerospin/core/contracts/CommandOutcomeSchema';
import { readRpcEnvelope } from '@zerospin/core/utils/readRpcEnvelope';
import {
  makeZerospinError,
  mapParseError,
  ZerospinErrorJsonSchema,
  type IAnyError,
  type IZerospinErrorJson,
} from '@zerospin/error';
import * as Effect from 'effect/Effect';
import * as Schema from 'effect/Schema';

import { AggregateChain } from '../AggregateChain/AggregateChain.js';
import {
  EvaluatedAggregateCommandSchema,
  type IEvaluatedAggregateCommand,
} from '../AggregateVersionChain/evaluatedAggregateCommand.js';
import { ServiceChain } from '../ServiceChain/ServiceChain.js';
import {
  EvaluatedServiceCommandSchema,
  type IEvaluatedServiceCommand,
} from '../ServiceVersionChain/evaluatedServiceCommand.js';

import type { ICommandDelivery } from './makeCommandDeliveryQueue.js';
import {
  aggregateCommandProducer,
  serviceCommandProducer,
} from './recordedCommandProducer.js';

type IProducerAcknowledgement = {
  id: `cmd_${string}`;
  acknowledgedSourceIndex: number;
  acknowledgedOperationIndex: number;
  destinationIndex: number;
};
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

/** Only explicit validation or identity refusals are terminal; transport and capacity remain recoverable. */
const captureAdmission = Effect.fn('captureRecordedAdmission')(function* (
  admission: Effect.Effect<
    IProducerAcknowledgement,
    IAnyError | IZerospinErrorJson
  >,
) {
  return yield* admission.pipe(
    Effect.map(progress => ({ progress })),
    Effect.catch(error => {
      if (
        Schema.is(ZerospinErrorJsonSchema)(error) &&
        [
          'recorded-command-position-stale',
          'command-admission-grant-invalid',
          'command-admission-contract-unavailable',
          'aggregate-chain-command-invalid',
          'aggregate-command-owner-mismatch',
          'aggregate-recorded-command-conflict',
          'aggregate-producer-binding-invalid',
          'aggregate-command-scope-mismatch',
          'service-version-unsupported',
          'service-command-invalid',
          'service-produced-command-invalid',
          'service-command-scope-mismatch',
          'service-recorded-command-conflict',
          'service-command-producer-invalid',
          'service-command-producer-mismatch',
          'public-async-command-forbidden',
          'admission-contract-not-found',
          'decode-command-payload-failed',
        ].includes(error.code)
      ) {
        return Effect.succeed({ admissionFailure: error });
      }
      return Effect.fail(error);
    }),
  );
});

/*
 * The source Chain must associate the destination’s evaluated outcome with
 * the exact recorded operation before makeCommandDeliveryQueue can save it.
 *
 * 1. Check the echoed source position.
 * 2. Ask the destination Chain for the original evaluation.
 * 3. Match the command identity and return its outcome.
 */
const acknowledgedPosition = Effect.fn('acknowledgedRecordedPosition')(
  function* (props: {
    delivery: ICommandDelivery;
    progress: IProducerAcknowledgement;
  }) {
    const { delivery, progress } = props;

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
    return destinationIndex;
  },
);

const observeDestinationOutcome = Effect.fn('observeRecordedCommandOutcome')(
  function* (props: {
    delivery: ICommandDelivery;
    progress: IProducerAcknowledgement;
    evaluated: IEvaluatedAggregateCommand | IEvaluatedServiceCommand;
    source: string;
  }) {
    const { delivery, progress, evaluated: reply, source } = props;
    const evaluated = yield* Schema.decodeUnknownEffect(
      Schema.toType(
        Schema.Union([
          EvaluatedAggregateCommandSchema,
          EvaluatedServiceCommandSchema,
        ]),
      ),
    )(reply, { onExcessProperty: 'error' }).pipe(
      mapParseError({
        code: 'command-delivery-outcome-invalid',
        prefix: 'Invalid destination evaluation',
      }),
    );
    const { destinationIndex } = progress;
    // 3 — An inconsistent response cannot release the destination queue.
    const recorded = delivery.command;
    const matches =
      recorded.type === 'aggregate'
        ? 'aggregateIndex' in evaluated &&
          evaluated.aggregateIndex === destinationIndex &&
          evaluated.aggregateName === recorded.command.aggregateName &&
          evaluated.aggregateId === recorded.command.aggregateId &&
          evaluated.aggregateVersion === recorded.command.aggregateVersion
        : 'serviceIndex' in evaluated &&
          evaluated.serviceIndex === destinationIndex &&
          evaluated.serviceName === recorded.command.serviceName &&
          evaluated.serviceVersion === recorded.command.serviceVersion;
    if (
      evaluated.id !== progress.id ||
      !matches ||
      evaluated.commandName !== recorded.command.commandName ||
      evaluated.contractVersion !== recorded.command.contractVersion ||
      evaluated.payload !== recorded.command.payload ||
      evaluated.kind !== 'actor' ||
      evaluated.origin !== 'recorded' ||
      evaluated.source !== source ||
      evaluated.sourceIndex !== delivery.sourceIndex ||
      evaluated.operationIndex !== delivery.operationIndex
    ) {
      return yield* makeZerospinError('command-delivery-result-conflict');
    }
    return { outcome: evaluated.outcome };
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
      const repo = yield* AggregateChain.getRepo({
        key: {
          systemId: source.systemId,
          aggregateName: recorded.command.aggregateName,
          aggregateId: recorded.command.aggregateId,
        },
      });
      const admission = yield* captureAdmission(
        Effect.promise(() =>
          repo.admitFromAggregateChain({
            source,
            position,
            command: recorded.command,
          }),
        ).pipe(Effect.flatMap(readRpcEnvelope)),
      );
      if ('admissionFailure' in admission) return admission;
      const aggregateIndex = yield* acknowledgedPosition({
        delivery,
        progress: admission.progress,
      });
      const evaluated = yield* Effect.promise(() =>
        repo.executeCommand({ aggregateIndex }),
      ).pipe(Effect.flatMap(readRpcEnvelope));
      return yield* observeDestinationOutcome({
        source: aggregateCommandProducer.address(source),
        delivery,
        progress: admission.progress,
        evaluated,
      });
    }
    const repo = yield* ServiceChain.getRepo({
      key: {
        systemId: source.systemId,
        serviceName: recorded.command.serviceName,
      },
    });
    const admission = yield* captureAdmission(
      Effect.promise(() =>
        repo.admitFromAggregateChain({
          source,
          position,
          command: recorded.command,
        }),
      ).pipe(Effect.flatMap(readRpcEnvelope)),
    );
    if ('admissionFailure' in admission) return admission;
    const serviceIndex = yield* acknowledgedPosition({
      delivery,
      progress: admission.progress,
    });
    const evaluated = yield* Effect.promise(() =>
      repo.executeCommand({ serviceIndex }),
    ).pipe(Effect.flatMap(readRpcEnvelope));
    return yield* observeDestinationOutcome({
      source: aggregateCommandProducer.address(source),
      delivery,
      progress: admission.progress,
      evaluated,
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
      const repo = yield* AggregateChain.getRepo({
        key: {
          systemId: source.systemId,
          aggregateName: recorded.command.aggregateName,
          aggregateId: recorded.command.aggregateId,
        },
      });
      const admission = yield* captureAdmission(
        Effect.promise(() =>
          repo.admitFromServiceChain({
            source,
            position,
            command: recorded.command,
          }),
        ).pipe(Effect.flatMap(readRpcEnvelope)),
      );
      if ('admissionFailure' in admission) return admission;
      const aggregateIndex = yield* acknowledgedPosition({
        delivery,
        progress: admission.progress,
      });
      const evaluated = yield* Effect.promise(() =>
        repo.executeCommand({ aggregateIndex }),
      ).pipe(Effect.flatMap(readRpcEnvelope));
      return yield* observeDestinationOutcome({
        source: serviceCommandProducer.address(source),
        delivery,
        progress: admission.progress,
        evaluated,
      });
    }
    const repo = yield* ServiceChain.getRepo({
      key: {
        systemId: source.systemId,
        serviceName: recorded.command.serviceName,
      },
    });
    const admission = yield* captureAdmission(
      Effect.promise(() =>
        repo.admitFromServiceChain({
          source,
          position,
          command: recorded.command,
        }),
      ).pipe(Effect.flatMap(readRpcEnvelope)),
    );
    if ('admissionFailure' in admission) return admission;
    const serviceIndex = yield* acknowledgedPosition({
      delivery,
      progress: admission.progress,
    });
    const evaluated = yield* Effect.promise(() =>
      repo.executeCommand({ serviceIndex }),
    ).pipe(Effect.flatMap(readRpcEnvelope));
    return yield* observeDestinationOutcome({
      source: serviceCommandProducer.address(source),
      delivery,
      progress: admission.progress,
      evaluated,
    });
  });
