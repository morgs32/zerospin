import { commandScheduleDbConfig } from '@zerospin/core/commandSchedule/commandScheduleTables';
import { makeDbConfig } from '@zerospin/core/drizzle/make/makeDbConfig/makeDbConfig';
import { makeTable, primitives } from '@zerospin/shapes';

import { resolutionOutboxShape } from '../actorVersionHistory/resolutionStorage.js';
import { actorEnrollmentDbConfig } from '../projection/actorEnrollmentDbConfig.js';

import { serviceExposedCommandsTable } from './serviceExposedCommandsTable.js';
import type { ServiceExposedPublicationSchema } from './serviceExposedPublication.js';

/** Resource progress and complete pending selected publication commit together. */
export const serviceProjectionDbConfig = makeDbConfig({
  tables: {
    ...actorEnrollmentDbConfig.tables,
    ...commandScheduleDbConfig.tables,
    materializationHead: makeTable({
      name: 'materializationHead',
      shape: {
        singletonId: primitives.integer({ primaryKey: true }),
        serviceIndex: primitives.integer(),
        dispositionChainHash: primitives.text(),
        selectionDenied: primitives.boolean({ defaultValue: false }),
      },
    }),
    exposedCommandOutbox: makeTable({
      name: 'exposedCommandOutbox',
      shape: {
        ...serviceExposedCommandsTable.shape,
        ...resolutionOutboxShape,
      },
    }),
  },
});

export type IServiceExposedPublication =
  typeof ServiceExposedPublicationSchema.Type;
