import { type IEvaluatedServiceCommand } from '@zerospin/core/contracts/evaluatedServiceCommand';
import { operationCodecs } from '@zerospin/core/contracts/operationCodecs';
import {
  isSubscribed,
  resolveModels,
} from '@zerospin/core/models/selectionModels';
import type { IAnyServiceRelease } from '@zerospin/core/service/types';
import { makeZerospinError, mapParseError } from '@zerospin/error';
import * as Effect from 'effect/Effect';
import * as Schema from 'effect/Schema';

import { resolveWorkContract } from '../externalOperations/resolveWorkContract.js';
import { advanceDispositionChainHash } from '../serviceDispositionChainHash/serviceDispositionChainHash.js';
import { serviceVersionArchiveDbConfig } from '../ServiceVersionArchive/serviceVersionArchiveDbConfig.js';

import { encodeServiceEvaluatedCommandRow } from './evaluatedServiceCommand.js';

/** Validate the entire fresh suffix before sending any Archive writes. */
export const validateEvaluatedCommandPublication = Effect.fn(
  'ServiceVersionChain.validateEvaluatedCommandPublication',
)(function* (props: {
  commands: readonly IEvaluatedServiceCommand[];
  head: { serviceIndex: number; dispositionChainHash: string };
  serviceRelease: IAnyServiceRelease;
}) {
  const { commands, head, serviceRelease } = props;
  if (commands.length > 64) {
    return yield* makeZerospinError(
      'service-evaluated-command-batch-too-large',
    );
  }
  let tip = head.serviceIndex;
  let previousDispositionChainHash = head.dispositionChainHash;
  const sources = resolveModels(serviceRelease);
  for (const command of commands) {
    if (command.outcome._tag === 'Failure' && command.operations.length > 0) {
      return yield* makeZerospinError(
        'service-evaluated-command-operations-invalid',
      );
    }
    let previous = -1;
    for (const operation of command.operations) {
      if (operation.operationIndex <= previous) {
        return yield* makeZerospinError(
          'service-evaluated-command-operations-invalid',
        );
      }
      previous = operation.operationIndex;
      if (operation.operationName === 'command') continue;
      if (operation.operationName === 'external') {
        yield* resolveWorkContract(serviceRelease, operation);
        continue;
      }
      const model = sources.models[operation.modelName];
      if (model === undefined || model.version !== operation.modelVersion) {
        return yield* makeZerospinError(
          'service-evaluated-command-model-invalid',
        );
      }
      const codecs = operationCodecs(
        model,
        isSubscribed(sources, model.modelName),
      ).operations;
      yield* Schema.decodeUnknownEffect(
        Schema.Union([
          codecs.create,
          codecs.update,
          codecs.delete,
          codecs.move,
        ]),
      )(
        {
          modelName: operation.modelName,
          modelVersion: operation.modelVersion,
          resourceId: operation.resourceId,
          operationName: operation.operationName,
          body: operation.body,
        },
        { onExcessProperty: 'error' },
      ).pipe(
        mapParseError({
          code: 'service-evaluated-command-operations-invalid',
          prefix: 'Invalid model operation in evaluated command',
        }),
      );
    }
    if (command.serviceIndex !== tip + 1) {
      return yield* makeZerospinError('service-execution-history-gap');
    }
    if (
      command.dispositionChainHash !==
      advanceDispositionChainHash({
        previousDispositionChainHash,
        serviceIndex: command.serviceIndex,
        commandId: command.id,
        outcome: command.outcome,
      })
    ) {
      return yield* makeZerospinError('service-evaluated-command-invalid');
    }
    yield* serviceVersionArchiveDbConfig.tables.commands
      .encodeRow(encodeServiceEvaluatedCommandRow(command))
      .pipe(
        mapParseError({
          code: 'service-evaluated-command-invalid',
          prefix: 'Invalid evaluated command row',
        }),
      );
    tip = command.serviceIndex;
    previousDispositionChainHash = command.dispositionChainHash;
  }
});
