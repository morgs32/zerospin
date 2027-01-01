import { commandScheduleDbConfig } from '@zerospin/core/commandSchedule/commandScheduleTables';
import { makeDbConfig } from '@zerospin/core/drizzle/make/makeDbConfig/makeDbConfig';
import { makeTable, primitives } from '@zerospin/shapes';

import { actorEnrollmentDbConfig } from '../projection/actorEnrollmentDbConfig.js';
import { actorResourceChangeIndex } from '../resourceBranch/resourceChangeIndex.js';

/** Service Actor resources and their selection index share a commit checkpoint. */
export const serviceProjectionDbConfig = makeDbConfig({
  tables: {
    ...actorEnrollmentDbConfig.tables,
    ...commandScheduleDbConfig.tables,
    resourceChangeIndex: actorResourceChangeIndex,
    materializationHead: makeTable({
      name: 'materializationHead',
      shape: {
        singletonId: primitives.integer({ primaryKey: true }),
        serviceIndex: primitives.integer(),
        dispositionChainHash: primitives.text(),
        selectionDenied: primitives.boolean({ defaultValue: false }),
      },
    }),
  },
});
