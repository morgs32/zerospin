import type { AggregateNodePushSchema } from '@zerospin/core/contracts/CommandSchema';
import { makeTx } from '@zerospin/core/drizzle/make/makeTx';
import type { ITx } from '@zerospin/core/drizzle/types';
import {
  NodePushAdmissionSchema,
  type INodePushAdmission,
} from '@zerospin/core/Node/NodePushAdmissionSchema';
import type { ISystemSpec } from '@zerospin/core/system/types';
import { makeZerospinError } from '@zerospin/error';
import * as Schema from 'effect/Schema';

import { isNextNodePushIndex } from '../../nextNodePushIndex.js';
import type { aggregateChainDbConfig } from '../aggregateChainDbConfig.js';
import { appendAggregateCommand } from '../appendAggregateCommand.js';
import {
  hasCurrentSessionGrant,
  matchesActorSessionAccess,
} from '../applySessionAccessTx.js';
import { prepareAggregateAdmission } from '../prepareAggregateAdmission.js';

import {
  advanceAggregateNodePushIndex,
  readAggregateNodeProducer,
} from './aggregateNodePushIndex.js';

const isCommandId = Schema.is(NodePushAdmissionSchema.members[0].fields.id);

export const admitFromAggregateNodeTx = makeTx(
  'AggregateChain.admitFromAggregateNodeTx',
)(function* (
  tx: ITx<typeof aggregateChainDbConfig>,
  props: {
    grantId?: string | undefined;
    entries: readonly {
      command: typeof AggregateNodePushSchema.Type;
      registered: ISystemSpec | undefined;
    }[];
    key: { systemId: string; aggregateId: string; aggregateName: string };
  },
) {
  const { entries, key } = props;
  const replies: INodePushAdmission[] = [];
  for (const { command, registered } of entries) {
    if (
      command.aggregateName !== key.aggregateName ||
      command.aggregateId !== key.aggregateId
    ) {
      return yield* makeZerospinError('aggregate-command-scope-mismatch');
    }
    const producer = yield* readAggregateNodeProducer(tx, command);
    if (
      (registered !== undefined &&
        !matchesActorSessionAccess(
          registered,
          key.aggregateName,
          command,
          props.grantId,
        )) ||
      (producer?.grantId ?? undefined) !== props.grantId ||
      (props.grantId !== undefined &&
        !hasCurrentSessionGrant(tx, command, props.grantId))
    ) {
      return yield* makeZerospinError('session-access-revoked');
    }
    if (
      !(yield* isNextNodePushIndex(
        producer?.lastPushIndex ?? 0,
        command.pushIndex,
      ))
    ) {
      if (producer?.lastPushIndex === command.pushIndex) {
        const id = producer.lastCommandId;
        if (!isCommandId(id)) {
          return yield* makeZerospinError('node-admission-checkpoint-invalid');
        }
        replies.push({ _tag: 'Admitted', id });
      } else {
        replies.push({ _tag: 'AlreadyAdmitted' });
      }
      continue;
    }
    yield* prepareAggregateAdmission(tx, command, registered);
    const admitted = yield* appendAggregateCommand(tx, command);
    replies.push({ _tag: 'Admitted', id: admitted.id });
    yield* advanceAggregateNodePushIndex(tx, command, admitted.id);
  }
  return replies;
});
