import type {
  DirectServiceCommandSchema,
  ServiceInitializationInputSchema,
} from '@zerospin/core/contracts/CommandSchema';
import { makeTx } from '@zerospin/core/drizzle/make/makeTx';
import type { ITx } from '@zerospin/core/drizzle/types';
import type { ISystemSpec } from '@zerospin/core/system/types';
import { makeZerospinError } from '@zerospin/error';

import { checkAdmissionGrant } from '../ownerOperations/admissionGrant.js';

import { appendServiceCommand } from './appendServiceCommand.js';
import { type serviceChainDbConfig } from './serviceChainDbConfig.js';

/** A fresh invocation has no retained-ID recovery path, even after an ambiguous timeout. */
export const admitDirectServiceCommandTx = makeTx(
  'ServiceChain.admitDirectServiceCommandTx',
)(function* (
  tx: ITx<typeof serviceChainDbConfig>,
  props: {
    command:
      | typeof DirectServiceCommandSchema.Type
      | typeof ServiceInitializationInputSchema.Type;
    key: { systemId: string; serviceName: string };
  },
  registered: ISystemSpec,
) {
  const { key, command } = props;
  yield* checkAdmissionGrant({ command, systemSpec: registered });
  if (command.serviceName !== key.serviceName) {
    return yield* makeZerospinError('service-command-scope-mismatch');
  }
  const { id, serviceIndex } = yield* appendServiceCommand(tx, command);
  return { ...command, id, serviceIndex };
});
