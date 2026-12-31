import { makeZerospinError } from '@zerospin/error';
import * as Effect from 'effect/Effect';

import { executeCommandsThrough } from '../executeCommandsThrough/executeCommandsThrough.js';
import { readAggregateCommandEvidence } from '../readAggregateCommand.js';
import { readOriginalEvaluation } from '../readOriginalEvaluation.js';

export const executeCommand = Effect.fn('AggregateChain.executeCommand')(
  function* (
    props: Parameters<typeof executeCommandsThrough>[0] & {
      key: { systemId: string; aggregateName: string; aggregateId: string };
      aggregateIndex: number;
    },
  ) {
    const { db, key, aggregateIndex } = props;
    if (!Number.isSafeInteger(aggregateIndex) || aggregateIndex < 1) {
      return yield* makeZerospinError('aggregate-execution-index-invalid');
    }
    yield* executeCommandsThrough(props);
    const evidence = yield* readAggregateCommandEvidence({
      db,
      key,
      aggregateIndex,
    });
    if (
      !evidence ||
      evidence.command.origin === 'subscription' ||
      evidence.command.outcome === null
    ) {
      return yield* makeZerospinError('aggregate-history-missing');
    }
    return yield* readOriginalEvaluation({ key, evidence });
  },
);
