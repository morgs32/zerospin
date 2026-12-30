import { it } from '@effect/vitest';
import { defineServiceContract } from '@zerospin/core/contracts/defineServiceContract';
import { makeContract } from '@zerospin/core/contracts/make/makeContract';
import { defineModel } from '@zerospin/core/models/defineModel';
import { makeModel } from '@zerospin/core/models/make/makeModel';
import { modelId } from '@zerospin/core/models/modelId';
import { defineService } from '@zerospin/core/service/defineService';
import { makeService } from '@zerospin/core/service/make/makeService';
import { makeSystem } from '@zerospin/core/system/make/makeSystem/makeSystem';
import { makeSystemSpec } from '@zerospin/core/system/make/makeSystemSpec';
import { primitives } from '@zerospin/shapes';
import { Effect, Exit } from 'effect';
import { describe, expect } from 'vitest';

import { checkSystemSpecCompatibility } from '../../src/SystemRepo/registerSystemSpec/checkSystemSpecCompatibility.ts';

describe('Retained Agent contract compatibility', () => {
  it.effect(
    'reserves a retained command name across disjoint owner and contract versions',
    () =>
      Effect.gen(function* () {
        const promotion = defineService({ name: 'promotion' });
        const release = defineServiceContract('release');
        const resource = defineModel({
          name: 'reservation',
          abbreviation: 'rsv',
        });
        const reservation = makeModel({
          definition: resource,
          version: 1,
          attributes: { dueAt: primitives.integer() },
          indexes: [],
        });
        const previous = makeService({
          definition: promotion,
          version: 1,
          models: { reservation },
          contracts: {
            release: makeContract({
              definition: release,
              version: 1,
              payload: {
                resourceId: modelId({ model: resource }),
                dueAt: primitives.integer(),
              },
              operations: { release: reservation.operations.delete },
              program: ({ operations, payload }) =>
                operations.release({ resourceId: payload.resourceId }),
            }),
          },
        });
        const candidate = makeService({
          definition: promotion,
          version: 2,
          models: {},
          contracts: {
            release: makeContract({
              definition: release,
              version: 2,
              resource,
            }),
          },
        });
        const retained = makeSystemSpec({
          system: makeSystem({
            name: 'shop',
            aggregates: {},
            services: { promotion: { releases: { 1: previous } } },
          }),
        });
        const incoming = makeSystemSpec({
          system: makeSystem({
            name: 'shop',
            aggregates: {},
            services: { promotion: { releases: { 2: candidate } } },
          }),
        });
        const exit = yield* Effect.exit(
          checkSystemSpecCompatibility(incoming, [retained]),
        );
        expect(Exit.findErrorOption(exit)).toMatchObject({
          value: {
            code: 'system-spec-version-mismatch',
            message: expect.stringContaining('release'),
          },
        });
      }),
  );
});
