import { expect, it } from '@effect/vitest';
import * as Effect from 'effect/Effect';

import {
  initial as aggregateInitial,
  openFixture as openAggregate,
} from '../../../packages/browser/tests/aggregateReplicaLifetimeFixture.ts';
import {
  initial as serviceInitial,
  openFixture as openService,
} from '../../../packages/browser/tests/serviceReplicaLifetimeFixture.ts';

it.effect(
  'rejects authored claims before installing an Aggregate replica view',
  () =>
    Effect.gen(function* () {
      const {
        receiver,
        readStorage,
        getState,
        authenticated,
        reports,
        outbox,
      } = yield* openAggregate();
      const before = readStorage();
      const state = getState();
      expect(() =>
        receiver.view({
          ...aggregateInitial,
          identity: {
            ...aggregateInitial.identity,
            claims: { ...aggregateInitial.identity.claims, claims: {} },
          },
        }),
      ).toThrow(expect.objectContaining({ code: 'session-claims-mismatch' }));
      expect(readStorage()).toEqual(before);
      expect(getState()).toBe(state);
      expect([authenticated, reports, outbox]).toEqual([[], [], []]);
    }),
);

it.effect(
  'rejects authored claims before installing a Service replica view',
  () =>
    Effect.gen(function* () {
      const {
        receiver,
        readStorage,
        readState,
        authenticated,
        reports,
        outbox,
      } = yield* openService();
      const before = readStorage();
      const state = readState();
      expect(() =>
        receiver.view({
          ...serviceInitial,
          identity: {
            ...serviceInitial.identity,
            claims: { ...serviceInitial.identity.claims, claims: {} },
          },
        }),
      ).toThrow(expect.objectContaining({ code: 'session-claims-mismatch' }));
      expect(readStorage()).toEqual(before);
      expect(readState()).toEqual(state);
      expect([authenticated, reports, outbox]).toEqual([[], [], []]);
    }),
);
