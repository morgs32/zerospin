import { primitives } from '@zerospin/shapes';
import { expect, it } from 'vitest';

import { makeActor } from '../src/actor/makeActor.ts';
import { defineAggregateActor } from '../src/aggregateActor/defineAggregateActor.ts';
import { makeActorSpec } from '../src/declaration/makeActorSpec.ts';
import { checkActorSpec } from '../src/declaration/ReleaseSpecSchemas.ts';
import { makeIdentity } from '../src/identity/makeIdentity.ts';
import { makeQueryDbVersion } from '../src/models/make/makeQueryDbVersion.ts';

it('validates the portable owner-wide identity at declaration and registration', () => {
  const declaration = {
    definition: defineAggregateActor({ name: 'observer' }),
    version: 1,
    db: makeQueryDbVersion({ models: {} }),
    selections: {},
    ownerWide: {
      identityShape: makeIdentity({ since: primitives.date() }),
      identity: { since: '2026-12-30T00:00:00.000Z' },
    },
  };
  const authored = makeActor(declaration);
  expect(authored).not.toHaveProperty('authentication');
  expect(authored).not.toHaveProperty('session');
  const spec = makeActorSpec(authored);
  expect(checkActorSpec(spec, {}, {}, ['aggregateId'])).toBe(true);

  const ownerWide = spec.ownerWide;
  if (!ownerWide) expect.fail('Missing owner-wide declaration');
  for (const invalid of [
    { ...ownerWide, identity: {} },
    { ...ownerWide, identity: { since: 42 } },
    { ...ownerWide, identity: { since: 'not-a-date' } },
    {
      ...ownerWide,
      identityShape: {
        since: { ...ownerWide.identityShape.since!, nullable: true },
      },
    },
  ]) {
    expect(
      checkActorSpec({ ...spec, ownerWide: invalid }, {}, {}, ['aggregateId']),
    ).toBe('Invalid owner-wide Actor declaration');
  }
  expect(() =>
    makeActor({
      ...declaration,
      ownerWide: {
        ...declaration.ownerWide,
        identity: { since: 'not-a-date' },
      },
    }),
  ).toThrow();
  const attemptedSession = { ...declaration, session: {} };
  expect(() => makeActor(attemptedSession)).toThrow(
    'Owner-wide Actor declaration cannot grant Session',
  );
});
