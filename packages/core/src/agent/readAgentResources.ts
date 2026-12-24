import * as Effect from 'effect/Effect';
import { pick } from 'es-toolkit';

import type { IDb } from '../drizzle/types.ts';
import { makeResourceFromEncodedRow } from '../Node/resourceEnvelope.ts';

import type { IAgentRelease } from './AgentReleaseSchema.ts';

/** Keep the envelope for transport. Only the field union is stored by the Agent. */
export const readAgentResources = Effect.fn('readAgentResources')(
  function* (props: { db: IDb; agent: IAgentRelease }) {
    const { db, agent } = props;
    return Object.values(agent.projections).flatMap(({ model, fields }) =>
      db
        .select()
        .from(model.drizzleSchema)
        .all()
        .map(encoded => {
          const resource = makeResourceFromEncodedRow(encoded, model);
          const { id, modelName, version, createdAt, updatedAt } = resource;
          return {
            ...pick(resource, fields),
            id,
            modelName,
            version,
            createdAt,
            updatedAt,
          };
        }),
    );
  },
);
