import type { EncodedActorAggregateCommandSchema } from '@zerospin/core/contracts/CommandSchema';
import { makeTx } from '@zerospin/core/drizzle/make/makeTx';
import type { ITx } from '@zerospin/core/drizzle/types';
import type { ISystemSpec } from '@zerospin/core/system/types';
import { makeZerospinError } from '@zerospin/error';

import { isNextNodePushIndex } from '../../nextNodePushIndex.js';
import { checkAdmissionGrant } from '../../ownerOperations/admissionGrant.js';
import { readExecutingSystemSpec } from '../../workerConfiguration/workerConfiguration.js';
import type { aggregateChainDbConfig } from '../aggregateChainDbConfig.js';
import { appendAggregateCommand } from '../appendAggregateCommand.js';

import {
  advanceAggregateNodePushIndex,
  readAggregateNodePushIndex,
} from './aggregateNodePushIndex.js';

export const admitFromAggregateNodeTx = makeTx(
  'AggregateChain.admitFromAggregateNodeTx',
)(function* (
  tx: ITx<typeof aggregateChainDbConfig>,
  props: {
    registered?: ISystemSpec | undefined;
    commands: readonly (typeof EncodedActorAggregateCommandSchema.Type)[];
    key: { systemId: string; aggregateId: string; aggregateName: string };
  },
) {
  const { commands: submittedCommands, key } = props;
  for (const command of submittedCommands) {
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
    yield* checkAdmissionGrant(
      command,
      props.registered ?? readExecutingSystemSpec(),
    );
    yield* appendAggregateCommand(tx, command);
    yield* advanceAggregateNodePushIndex(tx, command);
  }
  return submittedCommands.map(({ id, pushIndex }) => ({ id, pushIndex }));
});
