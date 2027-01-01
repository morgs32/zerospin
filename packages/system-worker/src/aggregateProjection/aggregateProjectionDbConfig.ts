import { aggregateExposedCommandsTable } from '@zerospin/core/aggregateSession/aggregateExposedCommandsTable';
import { makeDbConfig } from '@zerospin/core/drizzle/make/makeDbConfig/makeDbConfig';
import { makeTable, primitives } from '@zerospin/shapes';

import { resolutionOutboxShape } from '../actorVersionHistory/resolutionStorage.js';
import { actorEnrollmentDbConfig } from '../projection/actorEnrollmentDbConfig.js';
import { commandScheduleDbConfig } from '../projection/commandScheduleTables.js';
import { actorResourceChangeIndex } from '../resourceBranch/resourceChangeIndex.js';

const materializationHead = makeTable({
  name: 'materializationHead',
  shape: {
    singletonId: primitives.integer({ primaryKey: true }),
    aggregateIndex: primitives.integer(),
    dispositionChainHash: primitives.text(),
    selectionDenied: primitives.boolean({ defaultValue: false }),
  },
});

/** Actor resources, checkpoint and complete pending publication commit together. */
export const aggregateProjectionDbConfig = makeDbConfig({
  tables: {
    ...actorEnrollmentDbConfig.tables,
    ...commandScheduleDbConfig.tables,
    resourceChangeIndex: actorResourceChangeIndex,
    exposedCommandOutbox: makeTable({
      name: 'exposedCommandOutbox',
      shape: {
        ...aggregateExposedCommandsTable.shape,
        ...resolutionOutboxShape,
      },
    }),
    materializationHead,
  },
});
