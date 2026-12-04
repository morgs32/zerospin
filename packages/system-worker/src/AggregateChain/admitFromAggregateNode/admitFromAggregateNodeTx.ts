import type { EncodedActorAggregateCommandSchema } from '@zerospin/core/contracts/CommandSchema';
import { makeTx } from '@zerospin/core/drizzle/make/makeTx';
import type { ITx } from '@zerospin/core/drizzle/types';
import type { ISystemSpec } from '@zerospin/core/system/types';
import { makeZerospinError } from '@zerospin/error';

import { isNextNodePushIndex } from '../../nextNodePushIndex.js';
import type { aggregateChainDbConfig } from '../aggregateChainDbConfig.js';
import { appendAggregateCommand } from '../appendAggregateCommand.js';
import { prepareAggregateAdmission } from '../prepareAggregateAdmission.js';

import {
  advanceAggregateNodePushIndex,
  readAggregateNodePushIndex,
} from './aggregateNodePushIndex.js';

export const admitFromAggregateNodeTx = makeTx(
  'AggregateChain.admitFromAggregateNodeTx',
)(function* (
  tx: ITx<typeof aggregateChainDbConfig>,
  props: {
    entries: readonly {
      command: typeof EncodedActorAggregateCommandSchema.Type;
      registered: ISystemSpec | undefined;
    }[];
    key: { systemId: string; aggregateId: string; aggregateName: string };
  },
) {
  const { entries, key } = props;
  for (const { command, registered } of entries) {
    if (
      command.aggregateName !== key.aggregateName ||
      command.aggregateId !== key.aggregateId
    ) {
      return yield* makeZerospinError('aggregate-command-scope-mismatch');
    }
    const lastPushIndex = yield* readAggregateNodePushIndex(tx, command);
    if (!(yield* isNextNodePushIndex(lastPushIndex, command.pushIndex))) {
      continue;
    }
    yield* prepareAggregateAdmission(tx, command, registered);
    yield* appendAggregateCommand(tx, command);
    yield* advanceAggregateNodePushIndex(tx, command);
  }
  return entries.map(({ command: { id, pushIndex } }) => ({ id, pushIndex }));
});
