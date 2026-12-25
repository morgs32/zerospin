import type { AggregateNodePushSchema } from '@zerospin/core/contracts/CommandSchema';
import { makeTx } from '@zerospin/core/drizzle/make/makeTx';
import type { ITx } from '@zerospin/core/drizzle/types';
import { type INodePushAdmission } from '@zerospin/core/Node/NodePushAdmissionSchema';
import type { ISystemSpec } from '@zerospin/core/system/types';
import { makeZerospinError } from '@zerospin/error';
import * as Effect from 'effect/Effect';

import { checkNodeRetry } from '../../checkNodeRetry.js';
import { isNextNodePushIndex } from '../../nextNodePushIndex.js';
import type { aggregateChainDbConfig } from '../aggregateChainDbConfig.js';
import { appendAggregateCommand } from '../appendAggregateCommand.js';
import { prepareAggregateAdmission } from '../prepareAggregateAdmission.js';
import type { IAdmittedAggregateCommand } from '../types.js';

import {
  advanceAggregateNodePushIndex,
  readAggregateNodeProducer,
  readLocalNodePush,
} from './aggregateNodePushIndex.js';

export const admitFromAggregateNodeTx = makeTx(
  'AggregateChain.admitFromAggregateNodeTx',
)(function* (
  tx: ITx<typeof aggregateChainDbConfig>,
  props: {
    entries: readonly {
      command: typeof AggregateNodePushSchema.Type;
      registered: ISystemSpec | undefined;
      admittedCommand?: IAdmittedAggregateCommand | undefined;
    }[];
    key: { systemId: string; aggregateId: string; aggregateName: string };
  },
) {
  const { entries, key } = props;
  const replies: INodePushAdmission[] = [];
  for (const entry of entries) {
    const { command, registered, admittedCommand } = entry;
    if (
      command.aggregateName !== key.aggregateName ||
      command.aggregateId !== key.aggregateId
    ) {
      return yield* makeZerospinError('aggregate-command-scope-mismatch');
    }
    const producer = yield* readAggregateNodeProducer({ db: tx, command });
    if (
      !(yield* isNextNodePushIndex(
        producer?.lastPushIndex ?? 0,
        command.pushIndex,
      ))
    ) {
      // The synchronous lookup covers pushes appended within this page.
      // A concurrent append and compaction needs another read outside SQLite.
      if (!producer) {
        return yield* makeZerospinError('node-admission-checkpoint-invalid');
      }
      const retained = admittedCommand ?? readLocalNodePush(tx, command);
      if (!retained) {
        return yield* Effect.fail({
          _tag: 'ReadPublishedNodePush' as const,
          entry,
          producer,
        });
      }
      replies.push(yield* checkNodeRetry({ retained, command, producer }));
      continue;
    }
    yield* prepareAggregateAdmission(
      tx,
      { ...command, origin: 'session' },
      registered,
    );
    const admitted = yield* appendAggregateCommand(tx, {
      ...command,
      origin: 'session',
    });
    replies.push({ _tag: 'Admitted', id: admitted.id });
    yield* advanceAggregateNodePushIndex({ tx, command, id: admitted.id });
  }
  return replies;
});
