import { makeDbConfig } from '@zerospin/core/drizzle/make/makeDbConfig/makeDbConfig';
import { makeTable, primitives } from '@zerospin/shapes';

import { resourceBranchDbConfig } from '../resourceBranch/resourceBranch.js';

/** Both Actors stage owner rows here. Aggregate installation replaces them with selected keys. */
export const actorEnrollmentDbConfig = makeDbConfig({
  tables: {
    resourceChangeIndex: resourceBranchDbConfig.tables.resourceChangeIndex,
    actorEnrollment: makeTable({
      name: 'actorEnrollment',
      shape: {
        singletonId: primitives.integer({ primaryKey: true }),
        lastIndex: primitives.integer({ nullable: true }),
        modelName: primitives.text({ nullable: true }),
        resourceId: primitives.text({ nullable: true }),
        caughtUpThrough: primitives.integer({ nullable: true }),
        dispositionChainHash: primitives.text({ nullable: true }),
        ready: primitives.boolean({ defaultValue: false }),
        failureCode: primitives.text({ nullable: true }),
        notified: primitives.boolean({ defaultValue: false }),
      },
    }),
  },
});
