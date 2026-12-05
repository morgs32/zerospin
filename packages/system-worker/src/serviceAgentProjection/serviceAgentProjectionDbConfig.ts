import { makeDbConfig } from '@zerospin/core/drizzle/make/makeDbConfig/makeDbConfig';
import { makeTable } from '@zerospin/shapes';

import { resourceBranchDbConfig } from '../resourceBranch/resourceBranch.js';
import { serviceAgentExposedCommandsTable } from '../ServiceAgentVersionChain/serviceAgentVersionChainDbConfig.js';
import { serviceProjectionDbConfig } from '../serviceProjection/serviceProjectionDbConfig.js';

/** Complete pending public Agent output commits with its materialization. */
export const serviceAgentProjectionDbConfig = makeDbConfig({
  tables: {
    ...resourceBranchDbConfig.tables,
    materializationHead: serviceProjectionDbConfig.tables.materializationHead,
    exposedCommandOutbox: makeTable({
      name: 'exposedCommandOutbox',
      shape: serviceAgentExposedCommandsTable.shape,
    }),
  },
});

export type IServiceAgentExposedPublication =
  typeof serviceAgentProjectionDbConfig.tables.exposedCommandOutbox.codec.Type;
