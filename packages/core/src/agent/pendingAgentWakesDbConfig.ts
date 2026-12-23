import { makeTable, primitives } from '@zerospin/shapes';

import { makeDbConfig } from '../drizzle/make/makeDbConfig/makeDbConfig.ts';

/** Each pending deadline identifies a scheduled command and one resource. */
export const pendingAgentWakesDbConfig = makeDbConfig({
  tables: {
    pendingAgentWakes: makeTable({
      name: 'pendingAgentWakes',
      shape: {
        ruleName: primitives.text(),
        resourceId: primitives.text(),
        at: primitives.integer(),
      },
      indexes: [
        {
          name: 'pending_agent_wake_identity',
          columns: ['ruleName', 'resourceId'],
          unique: true,
        },
        {
          name: 'pending_agent_wake_deadline',
          columns: ['at', 'ruleName', 'resourceId'],
        },
      ],
    }),
  },
});
