import { describe, expect, it } from '@effect/vitest';
import type { IEvaluatedServiceCommand } from '@zerospin/core/contracts/evaluatedServiceCommand';
import { SystemSpecSchema } from '@zerospin/core/system/SystemSpecSchema';
import {
  ActorAccessDenied,
  defineAggregateActor,
  makeActor,
  makeAggregate,
  makeService,
  makeSystem,
  makeSystemSpec,
} from '@zerospin/sdk/server';
import { makeSystemHarness } from '@zerospin/sdk/testing';
import { readServiceResources } from '@zerospin/system-worker/serviceProjection/readServiceResources';
import * as Effect from 'effect/Effect';
import * as Exit from 'effect/Exit';
import * as Schema from 'effect/Schema';
import * as TestClock from 'effect/testing/TestClock';

import { openTestDb } from '../../../tests/support/openTestDb.ts';
import { addToCartV1 } from '../src/zerospin/aggregates/user/contracts/addToCartV1.ts';
import { applyPromotionV1 } from '../src/zerospin/aggregates/user/contracts/applyPromotionV1.ts';
import { removeFromCartV1 } from '../src/zerospin/aggregates/user/contracts/removeFromCartV1.ts';
import { removePromotionV1 } from '../src/zerospin/aggregates/user/contracts/removePromotionV1.ts';
import { cartV1 } from '../src/zerospin/aggregates/user/models/cart/CartV1.ts';
import { userAggregate } from '../src/zerospin/aggregates/user/userAggregate.ts';
import { expireReservationV1 } from '../src/zerospin/services/marketplace/ExpireReservationV1.ts';
import { marketplaceServiceReleaseV1 } from '../src/zerospin/services/marketplace/marketplaceServiceReleaseV1.ts';
import {
  halfOffPromotion,
  promotionReservationStatus,
} from '../src/zerospin/services/marketplace/promotionPolicy.ts';
import { ShoppingProvidersLive } from '../src/zerospin/ShoppingProvidersLive.ts';
import { shoppingLogin } from '../src/zerospin/verifyClerkIdentity.ts';

import {
  addToCart,
  applyPromotion,
  cartItem,
  marketplace,
  positions,
  releasePromotion,
  removePromotion,
  reservations,
  selection,
  user,
  userDb,
} from './shopping.ts';

// Exercise promotion and cart edits through the User and Marketplace owners.
const cartActor = makeActor({
  definition: defineAggregateActor({ name: 'user' }),
  version: 1,
  db: userDb,
  exposedModels: userDb.models,
  session: {},
  authentication: shoppingLogin,
  authorize: ({ identity, aggregateId }) =>
    identity.userId === aggregateId
      ? Effect.void
      : Effect.fail(new ActorAccessDenied()),
  contracts: {
    addToCart: addToCartV1,
    applyPromotion: applyPromotionV1,
    removePromotion: removePromotionV1,
    removeFromCart: removeFromCartV1,
  },
  selections: {
    cart: userDb.findMany(userDb.models.cart),
    cartItem: userDb.findMany(userDb.models.cartItem),
    cartSubmission: userDb.findMany(userDb.models.cartSubmission),
  },
});
const promotionSystem = makeSystem({
  name: 'shopping',
  aggregates: {
    user: {
      releases: {
        1: makeAggregate({
          definition: userAggregate,
          version: 1,
          models: userDb.models,
          actors: { user: cartActor },
        }),
      },
    },
  },
  services: {
    marketplace: {
      releases: { 1: marketplaceServiceReleaseV1 },
      scheduleDispatcher: 1,
    },
  },
});
const hold = { ...selection, userId: 'user_one' } as const;
const reservePromotion = {
  ...releasePromotion,
  commandName: 'reservePromotion',
} as const;

const shopping = Effect.gen(function* () {
  const harness = yield* makeSystemHarness({ system: promotionSystem });
  const rows = harness.systemApi.executeServiceQuery(reservations);
  const cart = harness.systemApi.executeAggregateQuery({
    ...user,
    query: userDb.findFirst(cartV1),
  });
  return { ...harness, rows, cart };
});

function heldRow(index: number) {
  return {
    id: `prv_${index}`,
    userId: `user_${index}`,
    promotion: halfOffPromotion,
    cartId: `crt_${index}`,
    status: 'reserved',
    createdAt: new Date(0),
    updatedAt: new Date(0),
    expiresAt: 600000,
  } as const;
}

describe('Shopping promotion reservations', () => {
  it.effect.each([1, 2])('only shows shopper %i their own reservation', index =>
    Effect.gen(function* () {
      const { db, config } = yield* openTestDb(
        marketplaceServiceReleaseV1.actors.shopper.db.models,
      );
      db.insert(config.schema.promotionReservation)
        .values([heldRow(1), heldRow(2)])
        .run();
      const rows = yield* readServiceResources(
        db,
        marketplaceServiceReleaseV1,
        marketplaceServiceReleaseV1.actors.shopper,
        { userId: `user_${index}` },
      );
      expect(rows).toMatchObject([{ id: `prv_${index}`, status: 'reserved' }]);
    }),
  );

  const claimed = { expiresAt: 0 } as const;
  const sameCart = { userId: 'user_one', cartId: 'crt_one' } as const;
  const committed = { status: 'committed', ...claimed } as const;
  it.effect.each([
    { holds: 99, row: { expiresAt: 1 }, expected: 'denied' },
    { holds: 99, row: { expiresAt: 0 }, expected: 'reserved' },
    { holds: 99, row: committed, expected: 'denied' },
    { holds: 99, row: { status: 'redeemed', ...claimed }, expected: 'denied' },
    { holds: 99, row: { status: 'released' }, expected: 'reserved' },
    {
      holds: 99,
      row: { status: 'denied', expiresAt: null },
      expected: 'reserved',
    },
    { holds: 0, row: sameCart, expected: 'denied' },
    { holds: 0, row: { ...sameCart, ...committed }, expected: 'denied' },
    { holds: 0, row: { ...sameCart, expiresAt: 0 }, expected: 'reserved' },
    { holds: 0, row: { userId: 'user_one' }, expected: 'reserved' },
  ] as const)(
    '$holds other holds plus $row make the next reservation $expected',
    ({ holds, row, expected }) =>
      Effect.gen(function* () {
        const { db, config, readDb } = yield* openTestDb(
          marketplaceServiceReleaseV1.models,
        );
        db.insert(config.schema.promotionReservation)
          .values([
            ...Array.from({ length: holds }, (_, index) => heldRow(index)),
            { ...heldRow(100), ...row },
          ])
          .run();
        const { result, operations } =
          yield* marketplaceServiceReleaseV1.contracts.reservePromotion.evaluate(
            {
              db: readDb,
              command: {
                ...reservePromotion,
                id: 'cmd_reserve',
                payload: hold,
              },
            },
          );
        expect(result).toMatchObject({
          status: expected,
          reservationId: 'prv_one',
          expiresAt: expected === 'reserved' ? 600000 : null,
        });
        expect(operations).toMatchObject([
          {
            operationName: 'create',
            resourceId: 'prv_one',
            body: { attributes: { status: expected } },
          },
        ]);
      }),
  );

  const expireReservation = {
    ...marketplace,
    origin: 'scheduled',
    schedule: { key: 'expiry/prv_one', sourceIndex: 1 },
    contractVersion: 1,
    commandName: 'expireReservation',
  } as const;
  const expiry = { resourceId: 'prv_one', dueAt: 600000 };
  const notReleasable = 'promotion-reservation-not-releasable';

  it.effect(
    'evaluates one expiry on repeated late drains using the original deadline',
    () =>
      Effect.gen(function* () {
        const release = marketplaceServiceReleaseV1;
        expect(release.scheduledContracts.expireReservation).toBe(
          expireReservationV1,
        );
        expect(release.contracts).not.toHaveProperty('expireReservation');
        const spec = Schema.decodeUnknownSync(SystemSpecSchema)(
          makeSystemSpec({ system: promotionSystem }),
        ).services.marketplace?.releases[1];
        expect(spec?.contracts.expireReservation).toBe(
          expireReservationV1.version,
        );
        expect(spec?.trustedContracts).not.toHaveProperty('expireReservation');

        const evaluatedExpiries: IEvaluatedServiceCommand[] = [];
        const observedRelease = makeService({
          definition: release.definition,
          version: release.version,
          layer: ShoppingProvidersLive,
          models: release.models,
          contracts: release.contracts,
          scheduledContracts: release.scheduledContracts,
          extensions: release.extensions,
          external: release.external,
          actors: release.actors,
          onEvaluatedCommand: input =>
            release.onEvaluatedCommand(input).pipe(
              Effect.tap(() =>
                Effect.sync(() => {
                  if (input.command.origin === 'scheduled') {
                    evaluatedExpiries.push(input.command);
                  }
                }),
              ),
            ),
        });
        const { push, systemApi, flush } = yield* makeSystemHarness({
          system: makeSystem({
            ...promotionSystem,
            services: {
              marketplace: {
                scheduleDispatcher: 1,
                releases: { 1: observedRelease },
              },
            },
          }),
        });
        const rows = systemApi.executeServiceQuery(reservations);
        yield* push({ ...reservePromotion, id: 'cmd_hold', payload: hold });

        // 1. Only the original 600000 ms deadline can match this reservation.
        yield* TestClock.adjust('11 minutes');
        yield* flush();
        const released = yield* rows;
        expect(released).toMatchObject([
          { id: 'prv_one', ...sameCart, status: 'expired', expiresAt: 600000 },
        ]);

        yield* flush();
        expect(yield* rows).toEqual(released);
        expect(evaluatedExpiries).toMatchObject([
          {
            id: expect.stringMatching(/^cmd_/u),
            serviceIndex: 2,
            commandName: 'expireReservation',
            schedule: expireReservation.schedule,
            outcome: { _tag: 'Success' },
          },
        ]);
      }),
  );

  it.effect('keeps a released hold released at the original deadline', () =>
    Effect.gen(function* () {
      const { push, flush, rows } = yield* shopping;
      yield* push({ ...reservePromotion, id: 'cmd_hold', payload: hold });
      yield* TestClock.adjust('1 minute');
      yield* push({ ...releasePromotion, id: 'cmd_release', payload: hold });
      yield* TestClock.adjust('9 minutes');
      yield* flush();
      expect(yield* rows).toMatchObject([
        { id: 'prv_one', status: 'released', expiresAt: 600000 },
      ]);
    }),
  );

  it.effect(
    'starts the ten minutes when Marketplace grants the selection',
    () =>
      Effect.gen(function* () {
        const { push, flush, cart, rows } = yield* shopping;
        yield* push({ ...addToCart, ...positions[1], payload: cartItem });
        yield* push({ ...applyPromotion, ...positions[2], payload: selection });
        expect(yield* cart).toMatchObject({
          id: 'crt_one',
          promotion: { promotion: 'half-off', reservationId: 'prv_one' },
        });
        expect(yield* rows).toEqual([]);

        yield* TestClock.adjust('2 minutes');
        yield* flush();
        const granted = yield* rows;
        expect(granted).toMatchObject([
          { id: 'prv_one', ...sameCart, status: 'reserved', expiresAt: 720000 },
        ]);
        const [row] = granted;
        if (!row) expect.fail('Expected a Marketplace hold');

        yield* TestClock.adjust(599999);
        yield* flush();
        expect(yield* rows).toEqual(granted);
        expect(promotionReservationStatus(row, 719999)).toBe('reserved');

        yield* TestClock.adjust(1);
        expect(yield* rows).toEqual(granted);
        expect(promotionReservationStatus(row, 720000)).toBe('expired');
        yield* flush();
        expect(yield* rows).toMatchObject([
          { id: 'prv_one', ...sameCart, status: 'expired', expiresAt: 720000 },
        ]);
      }),
  );

  it.effect('refuses to apply a promotion to an emptied cart', () =>
    Effect.gen(function* () {
      const { push, flush, cart, rows } = yield* shopping;
      yield* push({ ...addToCart, ...positions[1], payload: cartItem });
      yield* push({
        ...addToCart,
        ...positions[2],
        commandName: 'removeFromCart',
        payload: { id: cartItem.newCartItemId },
      });
      const empty = yield* cart;
      const refused = yield* Effect.exit(
        push({ ...applyPromotion, ...positions[3], payload: selection }),
      );
      expect(Exit.findErrorOption(refused)).toMatchObject({
        value: { code: 'promotion-cart-unavailable' },
      });
      expect(yield* cart).toEqual(empty);
      yield* flush();
      expect(yield* rows).toEqual([]);
    }),
  );

  it.effect(
    'refuses unavailable removal and duplicate selection without writes',
    () =>
      Effect.gen(function* () {
        const { push, flush, cart, rows } = yield* shopping;
        yield* push({ ...addToCart, ...positions[1], payload: cartItem });
        const absent = yield* cart;
        const removal = yield* Effect.exit(
          push({
            ...removePromotion,
            ...positions[2],
            payload: { cartId: 'crt_one' },
          }),
        );
        expect(Exit.findErrorOption(removal)).toMatchObject({
          value: { code: 'promotion-selection-unavailable' },
        });
        expect(yield* cart).toEqual(absent);
        yield* flush();
        expect(yield* rows).toEqual([]);

        yield* push({ ...applyPromotion, ...positions[3], payload: selection });
        const selected = yield* cart;
        const duplicate = yield* Effect.exit(
          push({
            ...applyPromotion,
            ...positions[4],
            payload: { ...selection, reservationId: 'prv_duplicate' },
          }),
        );
        expect(Exit.findErrorOption(duplicate)).toMatchObject({
          value: { code: 'promotion-already-selected' },
        });
        expect(yield* cart).toEqual(selected);
        yield* flush();
        expect(yield* rows).toMatchObject([
          { id: 'prv_one', status: 'reserved' },
        ]);
      }),
  );

  it.effect(
    'grants the last use once and makes it available after removal',
    () =>
      Effect.gen(function* () {
        const { push, flush, cart, rows, systemApi } = yield* shopping;
        for (let index = 0; index < 99; index += 1) {
          const row = heldRow(index);
          yield* push({
            ...reservePromotion,
            id: `cmd_seed_${index}`,
            payload: {
              userId: row.userId,
              cartId: row.cartId,
              promotion: row.promotion,
              reservationId: row.id,
            },
          });
        }
        const other = {
          aggregateId: 'user_two',
          nodeId: 'node_other',
          sessionId: 'sesn_other',
          claims: {
            ...applyPromotion.claims,
            aggregateId: 'user_two',
            identity: { userId: 'user_two' },
          },
        } as const;
        const otherCart = systemApi.executeAggregateQuery({
          ...user,
          aggregateId: other.aggregateId,
          query: userDb.findFirst(cartV1),
        });
        const otherSelection = {
          ...selection,
          cartId: 'crt_two',
          reservationId: 'prv_two',
        } as const;
        yield* push({ ...addToCart, ...positions[1], payload: cartItem });
        yield* push({
          ...addToCart,
          ...other,
          ...positions[1],
          payload: {
            ...cartItem,
            newCartId: 'crt_two',
            newCartItemId: 'cit_two',
          },
        });
        yield* push({ ...applyPromotion, ...positions[2], payload: selection });
        yield* push({
          ...applyPromotion,
          ...other,
          ...positions[2],
          payload: otherSelection,
        });
        const contenders = Effect.map(rows, current =>
          Object.fromEntries(
            current
              .filter(
                row => row.userId === 'user_one' || row.userId === 'user_two',
              )
              .map(row => [row.id, row.status]),
          ),
        );
        expect(yield* contenders).toEqual({});
        expect(yield* rows).toHaveLength(99);

        // Both User Aggregates commit before Marketplace receives either request.
        yield* flush();
        expect(yield* contenders).toEqual({
          prv_one: 'reserved',
          prv_two: 'denied',
        });
        yield* push({
          ...removePromotion,
          ...positions[3],
          payload: { cartId: 'crt_one' },
        });
        expect(yield* cart).toMatchObject({
          promotion: null,
          lastRemovedReservationId: 'prv_one',
        });
        expect(yield* contenders).toEqual({
          prv_one: 'reserved',
          prv_two: 'denied',
        });
        yield* push({
          ...removePromotion,
          ...other,
          ...positions[3],
          payload: { cartId: 'crt_two' },
        });
        yield* push({
          ...applyPromotion,
          ...other,
          ...positions[4],
          payload: { ...otherSelection, reservationId: 'prv_fresh' },
        });
        expect(yield* otherCart).toMatchObject({
          promotion: { promotion: 'half-off', reservationId: 'prv_fresh' },
          lastRemovedReservationId: null,
        });
        yield* flush();
        expect(yield* contenders).toEqual({
          prv_one: 'released',
          prv_two: 'denied',
          prv_fresh: 'reserved',
        });
      }),
  );

  it.effect.each([
    { name: 'the hold is one millisecond early', now: 599999, payload: expiry },
    {
      name: 'the original deadline differs',
      now: 600000,
      payload: { ...expiry, dueAt: 599999 },
    },
    {
      name: 'the reservation is missing',
      now: 600000,
      payload: { ...expiry, resourceId: 'prv_missing' },
    },
  ] as const)('refuses expiry when $name', ({ now, payload }) =>
    Effect.gen(function* () {
      const { db, config, readDb } = yield* openTestDb(
        marketplaceServiceReleaseV1.models,
      );
      const row = { ...heldRow(1), id: 'prv_one', ...sameCart } as const;
      db.insert(config.schema.promotionReservation).values(row).run();
      yield* TestClock.adjust(now);
      const failure = yield* Effect.exit(
        expireReservationV1.evaluate({
          command: { ...expireReservation, id: 'cmd_due', payload },
          db: readDb,
        }),
      );
      expect(Exit.findErrorOption(failure)).toMatchObject({
        value: { code: notReleasable },
      });
      expect(
        db.select().from(config.schema.promotionReservation).all(),
      ).toEqual([row]);
    }),
  );

  const protectedStates = ['committed', 'redeemed'] as const;
  const readProtectedReservation = (status: (typeof protectedStates)[number]) =>
    Effect.gen(function* () {
      const { db, config, readDb } = yield* openTestDb(
        marketplaceServiceReleaseV1.models,
      );
      const row = {
        ...heldRow(1),
        id: 'prv_one',
        ...sameCart,
        status,
      } as const;
      db.insert(config.schema.promotionReservation).values(row).run();
      return {
        readDb,
        row,
        rows: () => db.select().from(config.schema.promotionReservation).all(),
      };
    });

  it.effect.each(protectedStates)(
    'preserves %s capacity when an old expiry arrives',
    status =>
      Effect.gen(function* () {
        const { readDb, row, rows } = yield* readProtectedReservation(status);
        yield* TestClock.adjust('11 minutes');
        const expired = yield* Effect.exit(
          expireReservationV1.evaluate({
            command: { ...expireReservation, id: 'cmd_due', payload: expiry },
            db: readDb,
          }),
        );
        expect(Exit.findErrorOption(expired)).toMatchObject({
          value: { code: notReleasable },
        });
        expect(rows()).toEqual([row]);
      }),
  );

  it.effect.each(protectedStates)(
    'preserves %s capacity when the cart removes its selection',
    status =>
      Effect.gen(function* () {
        const { readDb, row, rows } = yield* readProtectedReservation(status);
        const released = yield* Effect.exit(
          marketplaceServiceReleaseV1.contracts.releasePromotion.evaluate({
            command: { ...releasePromotion, id: 'cmd_remove', payload: hold },
            db: readDb,
          }),
        );
        expect(Exit.findErrorOption(released)).toMatchObject({
          value: { code: 'promotion-conflict' },
        });
        expect(rows()).toEqual([row]);
      }),
  );

  it.effect.each(
    [reservePromotion, releasePromotion].flatMap(
      grant =>
        [
          { grant, field: 'userId', value: 'user_two' },
          { grant, field: 'cartId', value: 'crt_two' },
        ] as const,
    ),
  )(
    'rejects $grant.commandName with another $field',
    ({ grant, field, value }) =>
      Effect.gen(function* () {
        const { push, rows } = yield* shopping;
        yield* push({ ...reservePromotion, id: 'cmd_hold', payload: hold });
        const before = yield* rows;
        const refused = yield* Effect.exit(
          push({
            ...grant,
            id: 'cmd_conflict',
            payload: { ...hold, [field]: value },
          }),
        );
        expect(Exit.findErrorOption(refused)).toMatchObject({
          value: { code: 'promotion-conflict' },
        });
        expect(yield* rows).toEqual(before);
      }),
  );

  it.effect.each([
    { commandName: 'reservePromotion', payload: hold },
    { commandName: 'releasePromotion', payload: hold },
    { commandName: 'expireReservation', payload: expiry },
  ] as const)(
    'denies the shopper $commandName without changing the hold',
    input =>
      Effect.gen(function* () {
        const { push, rows } = yield* shopping;
        yield* push({ ...reservePromotion, id: 'cmd_hold', payload: hold });
        const before = yield* rows;
        const refused = yield* Effect.exit(
          push({
            ...marketplace,
            ...input,
            id: 'cmd_shopper',
            origin: 'direct',
            actorName: 'shopper',
            actorVersion: 1,
            contractVersion: 1,
            claims: { identity: { userId: 'user_two' }, claims: {} },
          }),
        );
        expect(Exit.findErrorOption(refused)).toMatchObject({
          value: { code: 'command-admission-grant-invalid' },
        });
        expect(yield* rows).toEqual(before);
      }),
  );
});
