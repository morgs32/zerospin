import type { ServiceNodePushSchema } from '@zerospin/core/contracts/CommandSchema';
import { makeTx } from '@zerospin/core/drizzle/make/makeTx';
import type { ITx } from '@zerospin/core/drizzle/types';
import { type INodePushAdmission } from '@zerospin/core/Node/NodePushAdmissionSchema';
import type { ISystemSpec } from '@zerospin/core/system/types';
import { makeZerospinError } from '@zerospin/error';
import * as Effect from 'effect/Effect';

import { checkNodeRetry } from '../../checkNodeRetry.js';
import { isNextNodePushIndex } from '../../nextNodePushIndex.js';
import { checkAdmissionGrant } from '../../ownerOperations/admissionGrant.js';
import { appendServiceCommand } from '../appendServiceCommand.js';
import { type serviceChainDbConfig } from '../serviceChainDbConfig.js';
import type { IServiceCommandOccurrence } from '../types.js';

import {
  advanceServiceNodePushIndex,
  readLocalServicePush,
  readServiceNodeProducer,
} from './serviceNodePushIndex.js';

/** Decide an ordered ordinary page once under the synchronous retention boundary. */

export const admitFromServiceNodeTx = makeTx(
  'ServiceChain.admitFromServiceNodeTx',
)(function* (
  tx: ITx<typeof serviceChainDbConfig>,
  entries: readonly {
    command: typeof ServiceNodePushSchema.Type;
    registered: ISystemSpec | undefined;
    admittedCommand?: IServiceCommandOccurrence;
  }[],
) {
  const replies: INodePushAdmission[] = [];
  for (const entry of entries) {
    const { command, registered } = entry;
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
      yield* checkAdmissionGrant({
        command: { ...command, origin: 'session' },
        systemSpec: registered,
      });
      const admitted = yield* appendServiceCommand(tx, {
        ...command,
        origin: 'session',
      });
      replies.push({ _tag: 'Admitted', id: admitted.id });
      yield* advanceServiceNodePushIndex(tx, command, admitted.id);
    } else {
      if (!producer) {
        return yield* makeZerospinError('node-admission-checkpoint-invalid');
      }
      const retained =
        entry.admittedCommand ?? readLocalServicePush(tx, command);
      if (!retained) {
        return yield* Effect.fail({
          _tag: 'ReadPublishedNodePush' as const,
          entry,
        });
      }
      replies.push(yield* checkNodeRetry({ retained, command, producer }));
    }
  }
  return replies;
});
