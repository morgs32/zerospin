import { commandScheduleDbConfig } from '@zerospin/core/commandSchedule/commandScheduleTables';
import { makeDbConfig } from '@zerospin/core/drizzle/make/makeDbConfig/makeDbConfig';
import { makeTable, primitives } from '@zerospin/shapes';

import { actorEnrollmentDbConfig } from '../projection/actorEnrollmentDbConfig.js';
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

/** Actor resources, selection changes and checkpoint commit together. */
export const aggregateProjectionDbConfig = makeDbConfig({
  tables: {
    ...actorEnrollmentDbConfig.tables,
    ...commandScheduleDbConfig.tables,
    resourceChangeIndex: actorResourceChangeIndex,
    materializationHead,
  },
});
