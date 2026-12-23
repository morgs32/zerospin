import { it } from '@effect/vitest';
import { defineServiceContract } from '@zerospin/core/contracts/defineServiceContract';
import { makeServiceAgentContractRelease } from '@zerospin/core/contracts/make/makeServiceAgentContractRelease';
import { makeServiceContractRelease } from '@zerospin/core/contracts/make/makeServiceContractRelease';
import { defineModel } from '@zerospin/core/models/defineModel';
import { modelId } from '@zerospin/core/models/modelId';
import { defineService } from '@zerospin/core/service/defineService';
import { makeServiceRelease } from '@zerospin/core/service/make/makeServiceRelease';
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
        const previous = makeServiceRelease(promotion, {
          version: 1,
          models: {},
          contracts: {
            release: makeServiceContractRelease(release, {
              version: 1,
              payload: {
                resourceId: modelId({ model: resource }),
                dueAt: primitives.integer(),
              },
            }),
          },
        });
        const candidate = makeServiceRelease(promotion, {
          version: 2,
          models: {},
          contracts: {
            release: makeServiceAgentContractRelease(release, {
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
