import type { ServiceNodePushSchema } from '@zerospin/core/contracts/CommandSchema';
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
import { checkAdmissionGrant } from '../../ownerOperations/admissionGrant.js';
import { appendServiceCommand } from '../appendServiceCommand.js';
import { type serviceChainDbConfig } from '../serviceChainDbConfig.js';

import {
  advanceServiceNodePushIndex,
  readServiceNodeProducer,
} from './serviceNodePushIndex.js';

/** Decide an ordered ordinary page once under the synchronous retention boundary. */
const isCommandId = Schema.is(NodePushAdmissionSchema.members[0].fields.id);

export const admitFromServiceNodeTx = makeTx(
  'ServiceChain.admitFromServiceNodeTx',
)(function* (
  tx: ITx<typeof serviceChainDbConfig>,
  entries: readonly {
    command: typeof ServiceNodePushSchema.Type;
    registered: ISystemSpec | undefined;
  }[],
) {
  const replies: INodePushAdmission[] = [];
  for (const { command, registered } of entries) {
    const producer = yield* readServiceNodeProducer(tx, command);
    if (
      yield* isNextNodePushIndex(
        producer?.lastPushIndex ?? 0,
        command.pushIndex,
      )
    ) {
      if (registered === undefined) {
        return yield* makeZerospinError(
          'command-admission-contract-unavailable',
        );
      }
      yield* checkAdmissionGrant({ command, systemSpec: registered });
      const admitted = yield* appendServiceCommand(tx, command);
      replies.push({ _tag: 'Admitted', id: admitted.id });
      yield* advanceServiceNodePushIndex(tx, command, admitted.id);
    } else {
      if (producer?.lastPushIndex === command.pushIndex) {
        const id = producer.lastCommandId;
        if (!isCommandId(id)) {
          return yield* makeZerospinError('node-admission-checkpoint-invalid');
        }
        replies.push({ _tag: 'Admitted', id });
      } else {
        replies.push({ _tag: 'AlreadyAdmitted' });
      }
    }
  }
  return replies;
});
