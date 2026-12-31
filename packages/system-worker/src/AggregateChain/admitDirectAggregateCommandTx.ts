import type {
  DirectAggregateCommandSchema,
  AggregateInitializationInputSchema,
} from '@zerospin/core/contracts/CommandSchema';
import { makeTx } from '@zerospin/core/drizzle/make/makeTx';
import type { ITx } from '@zerospin/core/drizzle/types';
import type { ISystemSpec } from '@zerospin/core/system/types';
import { makeZerospinError } from '@zerospin/error';

import { type aggregateChainDbConfig } from './aggregateChainDbConfig.js';
import { appendAggregateCommand } from './appendAggregateCommand.js';
import { prepareAggregateAdmission } from './prepareAggregateAdmission.js';

/** A fresh invocation has no retained-ID recovery path, even after an ambiguous timeout. */
export const admitDirectAggregateCommandTx = makeTx(
  'AggregateChain.admitDirectAggregateCommandTx',
)(function* (
  tx: ITx<typeof aggregateChainDbConfig>,
  props: {
    command:
      | typeof DirectAggregateCommandSchema.Type
      | typeof AggregateInitializationInputSchema.Type;
    key: { systemId: string; aggregateName: string; aggregateId: string };
    systemSpec: ISystemSpec;
  },
) {
  const { key, command } = props;
  if (
    command.aggregateName !== key.aggregateName ||
    command.aggregateId !== key.aggregateId
  ) {
    return yield* makeZerospinError('aggregate-command-scope-mismatch');
  }
  yield* prepareAggregateAdmission(tx, command, props.systemSpec);

  const { id, aggregateIndex } = yield* appendAggregateCommand(tx, command);
  return { ...command, id, aggregateIndex };
});
