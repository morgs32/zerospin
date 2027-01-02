import { primitives } from '@zerospin/shapes';
import * as Effect from 'effect/Effect';
import * as Schema from 'effect/Schema';
import { expect, it } from 'vitest';

import { makeActor } from '../src/actor/makeActor.ts';
import { defineAggregateActor } from '../src/aggregateActor/defineAggregateActor.ts';
import { makeActorSpec } from '../src/declaration/makeActorSpec.ts';
import { checkActorSpec } from '../src/declaration/ReleaseSpecSchemas.ts';
import { makeIdentity } from '../src/identity/makeIdentity.ts';
import { defineModel } from '../src/models/defineModel.ts';
import { makeModel } from '../src/models/make/makeModel.ts';
import { makeQueryDbVersion } from '../src/models/make/makeQueryDbVersion.ts';
import { projectModelSpec } from '../src/system/project/projectModelSpec.ts';

it('captures and validates the portable Actor identities query', () => {
  const membership = makeModel({
    definition: defineModel({ name: 'membership', abbreviation: 'mbr' }),
    version: 1,
    attributes: {
      userId: primitives.text(),
      active: primitives.boolean(),
    },
    indexes: [],
  });
  const db = makeQueryDbVersion({ models: { membership } });
  const declaration = {
    definition: defineAggregateActor({ name: 'member' }),
    version: 1,
    db,
    selections: {},
    identities: db.findMany(membership, { where: { active: true } }),
    authentication: {
      identity: makeIdentity({ userId: primitives.text() }),
      credentialsSchema: Schema.Never,
      authenticate: () => Effect.never,
    },
  };
  const actor = makeActor(declaration);
  const spec = makeActorSpec(actor);
  const models = { membership: { 1: projectModelSpec(membership) } };
  expect(checkActorSpec(spec, {}, models, 'aggregate')).toBe(true);
  expect(spec.identities).toMatchObject({
    modelName: 'membership',
    joinedModels: [],
    definition: { config: ['record', { where: ['record', { active: true }] }] },
  });
  expect(
    checkActorSpec(
      {
        ...spec,
        identities: {
          modelName: 'membership',
          joinedModels: ['unknown'],
          definition: { config: {} },
        },
      },
      {},
      models,
      'aggregate',
    ),
  ).toBe('Invalid Actor discovery declaration');
  expect(() =>
    makeActor({
      ...declaration,
      authentication: {
        ...declaration.authentication,
        identity: makeIdentity({ absent: primitives.text() }),
      },
    }),
  ).toThrow(
    'Actor member identities must read owner models and supply its complete identity',
  );
});
