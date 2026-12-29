import type { IAnyAggregateRelease } from '@zerospin/core/aggregate/types';
import { operationCodecs } from '@zerospin/core/contracts/operationCodecs';
import type { IDb } from '@zerospin/core/drizzle/types';
import { makeZerospinError, mapParseError } from '@zerospin/error';
import { desc, eq } from 'drizzle-orm';
import * as Effect from 'effect/Effect';
import * as Schema from 'effect/Schema';

import { originalSessionPush } from '../AggregateVersionArchive/aggregateSubmission.js';

import { aggregateVersionChainDbConfig } from './aggregateVersionChainDbConfig.js';
import type { IEvaluatedAggregateCommand } from './evaluatedAggregateCommand.js';

/** Validate the complete fresh suffix before any Archive can commit part of it. */
export const validateEvaluatedCommandPublication = Effect.fn(
  'AggregateVersionChain.validateEvaluatedCommandPublication',
)(function* (props: {
  commands: readonly IEvaluatedAggregateCommand[];
  aggregateRelease: IAnyAggregateRelease | undefined;
  publishedThrough: number;
  aggregateVersion: number;
  db: IDb<typeof aggregateVersionChainDbConfig>;
}) {
  const { db, commands, aggregateRelease, aggregateVersion, publishedThrough } =
    props;
  if (commands.length > 64) {
    return yield* makeZerospinError('aggregate-publication-batch-too-large');
  }
  const { nodePushArchives } = aggregateVersionChainDbConfig.schema;
  const pushes = new Map<string, number>();
  let tip = publishedThrough;
  for (const evaluatedCommand of commands) {
    if (
      evaluatedCommand.outcome.result._tag === 'Failure' &&
      evaluatedCommand.operations.length > 0
    ) {
      return yield* makeZerospinError(
        'aggregate-evaluated-command-operations-invalid',
      );
    }
    if (
      'claims' in evaluatedCommand &&
      !Schema.is(Schema.JsonObject)(evaluatedCommand.claims.identity)
    ) {
      return yield* makeZerospinError('aggregate-submission-identity-invalid');
    }
    // A duplicate across two Archives would bypass either Archive's unique index.
    const push = originalSessionPush(evaluatedCommand, aggregateVersion);
    if (push) {
      const { nodeId, pushIndex } = push;
      const last =
        pushes.get(nodeId) ??
        db
          .select({ last: nodePushArchives.lastPushIndex })
          .from(nodePushArchives)
          .where(eq(nodePushArchives.nodeId, nodeId))
          .orderBy(desc(nodePushArchives.lastPushIndex))
          .limit(1)
          .get()?.last ??
        0;
      if (pushIndex !== last + 1) {
        return yield* makeZerospinError('aggregate-push-order-invalid');
      }
      pushes.set(nodeId, pushIndex);
    }
    let previous = -1;
    for (const operation of evaluatedCommand.operations) {
      if (operation.operationIndex <= previous) {
        return yield* makeZerospinError(
          'aggregate-evaluated-command-operations-invalid',
        );
      }
      previous = operation.operationIndex;
      if (operation.operationName === 'command') continue;
      if (operation.operationName === 'external') {
        if (aggregateRelease === undefined) {
          return yield* makeZerospinError(
            'aggregate-evaluated-command-operations-invalid',
          );
        }
        continue;
      }
      const model = aggregateRelease?.models[operation.modelName];
      if (model === undefined || model.version !== operation.modelVersion) {
        return yield* makeZerospinError(
          'aggregate-evaluated-command-model-invalid',
        );
      }
      const codecs = operationCodecs(model).operations;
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
          code: 'aggregate-evaluated-command-operations-invalid',
          prefix: 'Invalid model operation in evaluated command',
        }),
      );
    }
    if (evaluatedCommand.aggregateIndex !== tip + 1) {
      return yield* makeZerospinError('aggregate-commands-gap');
    }
    tip = evaluatedCommand.aggregateIndex;
  }
});
