import { encodeCommandOutcomeColumns } from '@zerospin/core/contracts/commandOutcomeColumns';
import type { EncodedAggregateCommandSchema } from '@zerospin/core/contracts/CommandSchema';
import { nextCommandUuidV7 } from '@zerospin/core/contracts/nextCommandUuidV7';
import type { IAggregateSubscriptionCommand } from '@zerospin/core/contracts/subscriptionCommand';
import type { ICommandAdmissionInput } from '@zerospin/core/contracts/types';
import type { ITx } from '@zerospin/core/drizzle/types';
import { makeZerospinError } from '@zerospin/error';
import { makeFn } from '@zerospin/logger';
import { eq } from 'drizzle-orm';

import { encodeCommandProvenance } from '../commandProvenance.js';

import { aggregateChainDbConfig } from './aggregateChainDbConfig.js';

export const appendAggregateCommand = makeFn('appendAggregateCommand')(
  function* (
    tx: ITx<typeof aggregateChainDbConfig>,
    command:
      | ICommandAdmissionInput<typeof EncodedAggregateCommandSchema.Type>
      | (IAggregateSubscriptionCommand & { aggregateName: string }),
  ) {
    const progress = tx
      .select()
      .from(aggregateChainDbConfig.schema.commandProgress)
      .where(eq(aggregateChainDbConfig.schema.commandProgress.singleton, 1))
      .get();
    if (progress === undefined) {
      return yield* makeZerospinError('aggregate-command-progress-missing');
    }
    const aggregateIndex = progress.admittedThroughIndex + 1;
    if (aggregateIndex - progress.compactedThroughIndex > 64) {
      return yield* makeZerospinError({
        code: 'aggregate-admission-backlog-full',
        extra: { retryable: true },
      });
    }
    if (!Number.isSafeInteger(aggregateIndex)) {
      return yield* makeZerospinError('aggregate-input-index-exhausted');
    }
    const now = Date.now();
    const lastUuidV7 = nextCommandUuidV7(progress.lastUuidV7, now);
    const admittedCommand = {
      ...(command.origin === 'subscription'
        ? { ...command, admittedAt: new Date(now) }
        : command),
      id: `cmd_${command.aggregateName}_${lastUuidV7}` as const,
      aggregateIndex,
    };
    const {
      aggregateId: _aggregateId,
      aggregateName: _aggregateName,
      ...stored
    } = admittedCommand;
    const row = yield* aggregateChainDbConfig.tables.commands.encodeRow({
      ...stored,
      ...encodeCommandProvenance(admittedCommand),
      aggregateVersion:
        admittedCommand.origin === 'subscription'
          ? null
          : admittedCommand.aggregateVersion,
      payload:
        admittedCommand.origin === 'subscription'
          ? JSON.stringify(admittedCommand.payload)
          : admittedCommand.payload,
      ...encodeCommandOutcomeColumns(null),
    });
    tx.insert(aggregateChainDbConfig.schema.commands).values(row).run();
    tx.update(aggregateChainDbConfig.schema.commandProgress)
      .set({
        admittedThroughIndex: aggregateIndex,
        lastUuidV7,
        ...(command.origin === 'subscription' &&
        progress.finalizedThroughIndex + 1 === aggregateIndex
          ? { finalizedThroughIndex: aggregateIndex }
          : {}),
      })
      .where(eq(aggregateChainDbConfig.schema.commandProgress.singleton, 1))
      .run();
    return admittedCommand;
  },
);
