import type { ITx } from '@zerospin/core/drizzle/types';
import { makeEncodedRowFromResource } from '@zerospin/core/Node/resourceEnvelope';
import type { INodeSessionModels } from '@zerospin/core/Node/types';
import { sql } from 'drizzle-orm';
import * as Effect from 'effect/Effect';

import type { ILocalSessionResources } from '../browserSession/decodeSessionInputs.ts';
import { encodeSeedResources } from '../browserSession/encodeSeedResources.ts';

/** Seed complete declared rows inside the caller's metadata transaction. */
export const seedMockResourcesTx = Effect.fn('seedMockResourcesTx')(
  function* (props: {
    tx: ITx;
    sessionDefinition: INodeSessionModels;
    resources: ILocalSessionResources;
  }) {
    const { tx, sessionDefinition, resources } = props;
    const seeds = yield* encodeSeedResources({
      sessionDefinition,
      resources,
      invalidModelCode: 'mock-session-resource-model-invalid',
    });
    tx.run(sql.raw('PRAGMA defer_foreign_keys = ON;'));
    for (const { model, resource } of seeds) {
      const row = makeEncodedRowFromResource(resource, model);
      tx.insert(model.drizzleSchema).values(row).run();
    }
  },
);
