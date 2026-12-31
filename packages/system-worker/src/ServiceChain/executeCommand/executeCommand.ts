import { makeZerospinError } from '@zerospin/error';
import * as Effect from 'effect/Effect';

import { executeCommandsThrough } from '../executeCommandsThrough/executeCommandsThrough.js';
import { readOriginalEvaluation } from '../readOriginalEvaluation.js';
import { readServiceCommandEvidence } from '../readServiceCommand.js';

export const executeCommand = Effect.fn('ServiceChain.executeCommand')(
  function* (
    props: Parameters<typeof executeCommandsThrough>[0] & {
      key: { systemId: string; serviceName: string };
      serviceIndex: number;
    },
  ) {
    const { db, key, serviceIndex } = props;
    if (!Number.isSafeInteger(serviceIndex) || serviceIndex < 1) {
      return yield* makeZerospinError('service-execution-index-invalid');
    }
    yield* executeCommandsThrough(props);
    const evidence = yield* readServiceCommandEvidence({
      db,
      key,
      serviceIndex,
    });
    if (
      !evidence ||
      evidence.command.origin === 'subscription' ||
      evidence.command.outcome === null
    ) {
      return yield* makeZerospinError('service-finalized-history-missing');
    }
    return yield* readOriginalEvaluation({ key, evidence });
  },
);
