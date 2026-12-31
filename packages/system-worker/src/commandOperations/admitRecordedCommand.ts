import { validOriginalAccess } from '@zerospin/core/actor/ActorAccessSchema';
import type { ICommandOutcome } from '@zerospin/core/contracts/CommandOutcomeSchema';
import { readRpcEnvelope } from '@zerospin/core/utils/readRpcEnvelope';
import {
  encodeError,
  makeZerospinError,
  mapParseError,
  type IAnyError,
  type IZerospinErrorJson,
} from '@zerospin/error';
import type { IRpcEnvelope } from '@zerospin/logger';
import * as Effect from 'effect/Effect';
import * as Schema from 'effect/Schema';
import { isEqual } from 'es-toolkit';

import { AggregateChain } from '../AggregateChain/AggregateChain.js';
import { EvaluatedAggregateCommandSchema } from '../AggregateVersionChain/evaluatedAggregateCommand.js';
import { ServiceChain } from '../ServiceChain/ServiceChain.js';
import { EvaluatedServiceCommandSchema } from '../ServiceVersionChain/evaluatedServiceCommand.js';

import type { ICommandDelivery } from './makeCommandDeliveryQueue.js';
import {
  aggregateCommandProducer,
  RecordedAdmissionSchema,
  serviceCommandProducer,
  type IRecordedAdmissionBinding,
} from './recordedCommandProducer.js';

export type IRecordedCommandOutcome =
  | { outcome: ICommandOutcome; destinationIndex: number }
  | { admissionFailure: IZerospinErrorJson };
type IRecordedCommandDelivery = Pick<
  ICommandDelivery,
  'sourceIndex' | 'operationIndex' | 'command'
>;
type IAggregateChainDelivery = {
  source: { systemId: string; aggregateName: string; aggregateId: string };
  delivery: IRecordedCommandDelivery;
};
type IServiceChainDelivery = {
  source: { systemId: string; serviceName: string };
  delivery: IRecordedCommandDelivery;
};

const DestinationEvaluation = Schema.toType(
  Schema.Union([
    EvaluatedAggregateCommandSchema,
    EvaluatedServiceCommandSchema,
  ]),
);

/** Match the destination's decision to the frozen operation before settling.
 * 1. Verify the full refusal binding or the echoed source position.
 * 2. Read the original at the assigned position.
 * 3. Verify the entire recorded command before consuming its outcome.
 */
const observeDestinationOutcome = Effect.fn('observeRecordedCommandOutcome')(
  function* (props: {
    reply: IRpcEnvelope<unknown, IZerospinErrorJson>;
    delivery: IRecordedCommandDelivery;
    destination: IRecordedAdmissionBinding['destination'];
    source: string;
    readOriginal: (
      index: number,
    ) => Effect.Effect<unknown, IAnyError | IZerospinErrorJson>;
  }) {
    const { reply, delivery, destination, source, readOriginal } = props;
    const value = yield* readRpcEnvelope(reply).pipe(
      Effect.mapError(error =>
        error.code === 'rpc-envelope-invalid'
          ? makeZerospinError('command-delivery-admission-invalid')
          : error,
      ),
    );
    const decision = yield* Schema.decodeUnknownEffect(RecordedAdmissionSchema)(
      value,
      { onExcessProperty: 'error' },
    ).pipe(
      mapParseError({
        code: 'command-delivery-admission-invalid',
        prefix: 'Invalid recorded command admission',
      }),
    );
    const { sourceIndex, operationIndex, command: recorded } = delivery;
    if ('_tag' in decision) {
      const { _tag, diagnostic, ...binding } = decision;
      if (
        !isEqual(binding, {
          destination,
          source,
          position: { sourceIndex, operationIndex },
          command: recorded.command,
        })
      ) {
        return yield* makeZerospinError('command-delivery-admission-invalid');
      }
      return {
        admissionFailure: yield* encodeError(makeZerospinError(diagnostic)),
      };
    }
    const { destinationIndex, id } = decision;
    if (
      !Number.isSafeInteger(destinationIndex) ||
      destinationIndex < 1 ||
      decision.acknowledgedSourceIndex !== sourceIndex ||
      decision.acknowledgedOperationIndex !== operationIndex
    ) {
      return yield* makeZerospinError('command-delivery-position-invalid');
    }
    const original = yield* readOriginal(destinationIndex);

    const evaluated = yield* Schema.decodeUnknownEffect(DestinationEvaluation)(
      original,
      { onExcessProperty: 'error' },
    ).pipe(
      mapParseError({
        code: 'command-delivery-outcome-invalid',
        prefix: 'Invalid destination evaluation',
      }),
    );
    if (
      evaluated.origin === 'subscription' ||
      !validOriginalAccess(evaluated)
    ) {
      return yield* makeZerospinError('command-delivery-outcome-invalid');
    }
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
      evaluated.id !== id ||
      !matches ||
      evaluated.commandName !== recorded.command.commandName ||
      evaluated.contractVersion !== recorded.command.contractVersion ||
      evaluated.payload !== recorded.command.payload ||
      evaluated.origin !== 'operation' ||
      evaluated.source !== source ||
      evaluated.sourceIndex !== sourceIndex ||
      evaluated.operationIndex !== operationIndex
    ) {
      return yield* makeZerospinError('command-delivery-result-conflict');
    }
    return { outcome: evaluated.outcome, destinationIndex };
  },
);

const readAggregateOriginal =
  (repo: Pick<AggregateChain, 'executeCommand'>) => (aggregateIndex: number) =>
    Effect.promise(() => repo.executeCommand({ aggregateIndex })).pipe(
      Effect.flatMap(readRpcEnvelope),
    );

const readServiceOriginal =
  (repo: Pick<ServiceChain, 'executeCommand'>) => (serviceIndex: number) =>
    Effect.promise(() => repo.executeCommand({ serviceIndex })).pipe(
      Effect.flatMap(readRpcEnvelope),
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
      );
      return yield* observeDestinationOutcome({
        reply,
        delivery,
        source: aggregateCommandProducer.address(source),
        destination,
        readOriginal: readAggregateOriginal(repo),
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
    );
    return yield* observeDestinationOutcome({
      reply,
      delivery,
      source: aggregateCommandProducer.address(source),
      destination,
      readOriginal: readServiceOriginal(repo),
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
      );
      return yield* observeDestinationOutcome({
        reply,
        delivery,
        source: serviceCommandProducer.address(source),
        destination,
        readOriginal: readAggregateOriginal(repo),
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
    );
    return yield* observeDestinationOutcome({
      reply,
      delivery,
      source: serviceCommandProducer.address(source),
      destination,
      readOriginal: readServiceOriginal(repo),
    });
  });
