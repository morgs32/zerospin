import type { IEvaluatedServiceCommand } from '@zerospin/core/contracts/evaluatedServiceCommand';
import { makeTx } from '@zerospin/core/drizzle/make/makeTx';
import type { ITx } from '@zerospin/core/drizzle/types';
import { eq } from 'drizzle-orm';

import { serviceVersionChainDbConfig } from './serviceVersionChainDbConfig.js';

const { historyHead } = serviceVersionChainDbConfig.schema;

/** Publish the last command after the entire fresh suffix is durable. */
export const appendEvaluatedCommandsTx = makeTx(
  'ServiceVersionChain.appendEvaluatedCommandsTx',
)(function* (
  tx: ITx<typeof serviceVersionChainDbConfig>,
  command: IEvaluatedServiceCommand,
) {
  tx.update(historyHead)
    .set({
      serviceIndex: command.serviceIndex,
      commandId: command.id,
      dispositionChainHash: command.dispositionChainHash,
    })
    .where(eq(historyHead.singletonId, 1))
    .run();
});
