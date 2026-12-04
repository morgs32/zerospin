import type { EncodedActorServiceCommandSchema } from '@zerospin/core/contracts/CommandSchema';
import { makeTx } from '@zerospin/core/drizzle/make/makeTx';
import type { ITx } from '@zerospin/core/drizzle/types';
import type { ISystemSpec } from '@zerospin/core/system/types';
import { makeZerospinError } from '@zerospin/error';

import { isNextNodePushIndex } from '../../nextNodePushIndex.js';
import { checkAdmissionGrant } from '../../ownerOperations/admissionGrant.js';
import { appendServiceCommand } from '../appendServiceCommand.js';
import { type serviceChainDbConfig } from '../serviceChainDbConfig.js';

import {
  advanceServiceNodePushIndex,
  readServiceNodePushIndex,
} from './serviceNodePushIndex.js';

/** Decide an ordered ordinary page once under the synchronous retention boundary. */
export const admitFromServiceNodeTx = makeTx(
  'ServiceChain.admitFromServiceNodeTx',
)(function* (
  tx: ITx<typeof serviceChainDbConfig>,
  entries: readonly {
    command: typeof EncodedActorServiceCommandSchema.Type;
    registered: ISystemSpec | undefined;
  }[],
) {
  for (const { command, registered } of entries) {
    const lastPushIndex = yield* readServiceNodePushIndex(tx, command);
    if (yield* isNextNodePushIndex(lastPushIndex, command.pushIndex)) {
      if (registered === undefined) {
        return yield* makeZerospinError(
          'command-admission-contract-unavailable',
        );
      }
      yield* checkAdmissionGrant(command, registered);
      yield* appendServiceCommand(tx, command);
      yield* advanceServiceNodePushIndex(tx, command);
    }
  }
  return entries.map(({ command: { id, pushIndex } }) => ({ id, pushIndex }));
});
