import { expect, it } from '@effect/vitest';
import { readServiceResources } from '@zerospin/system-worker/serviceProjection/readServiceResources';
import * as Effect from 'effect/Effect';
import * as TestClock from 'effect/testing/TestClock';
import { vi } from 'vitest';

import { openTestDb } from '../../../tests/support/openTestDb.ts';
import { readReservationStatus } from '../src/readReservationStatus.ts';
import { marketplaceServiceReleaseV1 } from '../src/zerospin/services/marketplace/marketplaceServiceReleaseV1.ts';
import { halfOffPromotion } from '../src/zerospin/services/marketplace/promotionPolicy.ts';

const { authenticateRequest, getApi } = vi.hoisted(() => ({
  authenticateRequest: vi.fn(),
  getApi: vi.fn(),
}));
vi.mock('@clerk/backend', () => ({
  createClerkClient: () => ({ authenticateRequest }),
}));
vi.mock('@zerospin/core/utils/getApi/getApi', () => ({ getApi }));

it.effect(
  'serves only the signed-in shopper’s status and enforces the deadline before scheduled expiry',
  () =>
    Effect.gen(function* () {
      const release = marketplaceServiceReleaseV1;
      const shopper = release.actors.shopper;
      const { db, config } = yield* openTestDb(shopper.db.models);
      db.insert(config.schema.promotionReservation)
        .values({
          id: 'prv_alice',
          userId: 'alice',
          cartId: 'crt_alice',
          promotion: halfOffPromotion,
          status: 'reserved',
          expiresAt: 600000,
          createdAt: new Date(0),
          updatedAt: new Date(0),
        })
        .run();

      authenticateRequest.mockImplementation(async (request: Request) => ({
        status: 'signed-in',
        headers: new Headers(),
        toAuth: () => ({
          getToken: async () => request.headers.get('Authorization'),
        }),
      }));
      const admit = vi.fn(
        ({ credentials: { token } }: { credentials: { token: string } }) => ({
          readResource: ({
            modelName,
            id,
          }: {
            modelName: string;
            id: string;
          }) =>
            readServiceResources(db, release, shopper, { userId: token }).pipe(
              Effect.map(rows =>
                rows.find(row => row.modelName === modelName && row.id === id),
              ),
            ),
        }),
      );
      const service = vi.fn(() => ({ admit }));
      getApi.mockReturnValue(
        (select: (gateway: { service: typeof service }) => object) =>
          Effect.sync(() => select({ service })),
      );
      vi.stubEnv('CLERK_SECRET_KEY', 'test-only');
      try {
        yield* TestClock.adjust('599999 millis');
        const url =
          'https://shopping.zerospin.localhost/reservations/prv_alice/status';
        const alice = new Request(url, { headers: { Authorization: 'alice' } });
        const bob = new Request(url, { headers: { Authorization: 'bob' } });
        const own = yield* readReservationStatus(alice, 'prv_alice');
        expect(own.status).toBe(200);
        expect(own.headers.get('Cache-Control')).toBe('private, no-store');
        expect(yield* Effect.promise(() => own.text())).toBe('reserved');
        expect(service).toHaveBeenCalledWith(
          expect.objectContaining({
            systemName: 'shopping',
            name: 'marketplace',
            version: 1,
          }),
        );
        expect(admit).toHaveBeenCalledWith({
          actorName: 'shopper',
          actorVersion: 1,
          credentials: { token: 'alice' },
        });

        const invisible = yield* readReservationStatus(bob, 'prv_alice');
        expect(invisible.status).toBe(404);
        expect(invisible.headers.get('Cache-Control')).toBe(
          'private, no-store',
        );
        expect(yield* Effect.promise(() => invisible.text())).toBe(
          'Reservation unavailable.',
        );
        expect(admit).toHaveBeenLastCalledWith({
          actorName: 'shopper',
          actorVersion: 1,
          credentials: { token: 'bob' },
        });

        yield* TestClock.adjust('1 millis');
        const expired = yield* readReservationStatus(alice, 'prv_alice');
        expect(expired.status).toBe(200);
        expect(yield* Effect.promise(() => expired.text())).toBe('expired');
      } finally {
        vi.unstubAllEnvs();
      }
    }),
);
