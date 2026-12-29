import type { IDb } from '@zerospin/core/drizzle/types';
import { readRpcEnvelope } from '@zerospin/core/utils/readRpcEnvelope';
import { makeZerospinError } from '@zerospin/error';
import { eq } from 'drizzle-orm';
import * as Effect from 'effect/Effect';

import { getPublishedServiceHistory } from './getPublishedServiceHistory.js';
import {
  decodePublishedInput,
  readOriginalInput,
} from './readOriginalEvaluation.js';
import { readServiceCommandOccurrence } from './readServiceCommandOccurrence.js';
import { serviceChainDbConfig } from './serviceChainDbConfig.js';

/** Read an admitted command from published history or the local suffix. */
export const readServiceCommandEvidence = Effect.fn(
  'ServiceChain.readServiceCommandEvidence',
)(function* (props: {
  db: IDb<typeof serviceChainDbConfig>;
  key: { systemId: string; serviceName: string };
  serviceIndex: number;
}) {
  const { db, key, serviceIndex } = props;
  const { commands, admissionPosition, finalizedPosition } =
    serviceChainDbConfig.schema;
  const admittedThrough =
    db.select().from(admissionPosition).get()?.lastIndex ?? 0;
  if (serviceIndex > admittedThrough) return null;
  const compactedThrough =
    db.select().from(finalizedPosition).get()?.compactedThroughIndex ?? 0;
  if (serviceIndex <= compactedThrough) {
    const { history, publisherVersion } = yield* getPublishedServiceHistory({
      db,
      key,
      throughIndex: serviceIndex,
    });
    const evaluated = yield* Effect.promise(() =>
      history.getEvaluatedCommand({ serviceIndex }),
    ).pipe(Effect.flatMap(readRpcEnvelope));
    if (evaluated === null) {
      return yield* makeZerospinError('service-finalized-history-missing');
    }
    return yield* decodePublishedInput({
      key,
      serviceIndex: serviceIndex,
      publisherVersion,
      reply: evaluated,
    });
  }
  const row = db
    .select()
    .from(commands)
    .where(eq(commands.serviceIndex, serviceIndex))
    .get();
  if (row === undefined) {
    return yield* makeZerospinError('service-admitted-history-missing');
  }
  return {
    command: readServiceCommandOccurrence(row, key),
  };
});

/** Consumers of admitted history receive the original outcome without release operations. */
export const readServiceCommand = Effect.fn('ServiceChain.readServiceCommand')(
  function* (props: Parameters<typeof readServiceCommandEvidence>[0]) {
    const { db, key, serviceIndex } = props;
    const evidence = yield* readServiceCommandEvidence({
      db,
      key,
      serviceIndex,
    });
    return evidence ? yield* readOriginalInput({ key, evidence }) : null;
  },
);
