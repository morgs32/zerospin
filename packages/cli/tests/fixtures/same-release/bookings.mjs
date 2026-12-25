import { makeActor } from '@zerospin/core/actor/makeActor';
import { defineServiceContract } from '@zerospin/core/contracts/defineServiceContract';
import { makeContract } from '@zerospin/core/contracts/make/makeContract';
import { makeCommandOperation } from '@zerospin/core/contracts/makeCommandOperation';
import { defineModel } from '@zerospin/core/models/defineModel';
import { makeModel } from '@zerospin/core/models/make/makeModel';
import { makeQueryDbVersion } from '@zerospin/core/models/make/makeQueryDbVersion';
import { defineService } from '@zerospin/core/service/defineService';
import { makeService } from '@zerospin/core/service/make/makeService';
import { defineServiceActor } from '@zerospin/core/serviceActor/defineServiceActor';
import { ContractError } from '@zerospin/error';
import { primitives } from '@zerospin/shapes';
import { env } from 'cloudflare:workers';
import * as Effect from 'effect/Effect';
import * as Schema from 'effect/Schema';

const reservationsService = defineService({ name: 'reservations' });
const inventoryService = defineService({ name: 'inventory' });
const reservationId = primitives.id({ abbreviation: 'rsv' });
const handler = globalThis.PATCHED ? 'corrected' : 'original';
const night = globalThis.PATCHED ? 86_400_000 : 3_600_000;

export const reservation = makeModel({
  definition: defineModel({ name: 'reservation', abbreviation: 'rsv' }),
  version: 1,
  attributes: {
    expiresAt: primitives.integer(),
    bookedBy: primitives.text(),
    mappedBy: primitives.text(),
  },
  indexes: [],
});
export const hold = makeModel({
  definition: defineModel({ name: 'hold', abbreviation: 'hld' }),
  version: 1,
  attributes: { reservationId },
  indexes: [],
});

const Hold = makeContract({
  definition: defineServiceContract('Hold'),
  version: 1,
  payload: { reservationId },
  result: Schema.String,
  operations: { create: hold.operations.create },
  program: Effect.fn(function* ({ payload, operations }) {
    yield* operations.create({
      resourceId: 'hld_' + payload.reservationId.slice(4),
      attributes: { reservationId: payload.reservationId },
    });
    return payload.reservationId;
  }),
});

const completeBooking = makeContract({
  definition: defineServiceContract('completeBooking'),
  version: 1,
  payload: { reservationId, mappedBy: primitives.text() },
  operations: { update: reservation.operations.update },
  program: Effect.fn(function* ({ payload, operations }) {
    yield* operations.update({
      resourceId: payload.reservationId,
      attributes: { mappedBy: payload.mappedBy },
    });
  }),
});

const Book = makeContract({
  definition: defineServiceContract('Book'),
  version: 1,
  payload: {
    reservationId,
    checkIn: primitives.integer(),
    nights: primitives.integer(),
  },
  failures: {
    aliceMissing: ContractError.schema({
      code: 'alice-reservation-missing',
    }),
  },
  models: { reservation: { model: reservation, fields: ['bookedBy'] } },
  guard: Effect.fn(function* ({ payload, db, failures }) {
    if (payload.reservationId !== 'rsv_bob') return;
    const alice = yield* db.findFirst(reservation, {
      where: { id: { eq: 'rsv_alice' } },
    });
    if (alice?.bookedBy !== 'original') {
      return yield* failures.aliceMissing.make({
        message: 'Bob requires the original Alice reservation',
      });
    }
  }),
  operations: {
    create: reservation.operations.create,
    holdInventory: makeCommandOperation({
      destination: { service: inventoryService, version: 1 },
      contract: Hold,
      onSuccess: {
        contract: completeBooking,
        payload: ({ success }) =>
          Effect.succeed({ reservationId: success, mappedBy: handler }),
      },
    }),
  },
  program: Effect.fn(function* ({ payload, operations }) {
    yield* operations.create({
      resourceId: payload.reservationId,
      attributes: {
        expiresAt: payload.checkIn + payload.nights * night,
        bookedBy: handler,
        mappedBy: 'pending',
      },
    });
    if (payload.reservationId === 'rsv_rollback' && env.FAIL_BOOKING === true) {
      throw new Error('Interrupted after staging reservation');
    }
    if (
      payload.reservationId === 'rsv_alice' ||
      payload.reservationId === 'rsv_bob'
    ) {
      yield* operations.holdInventory({
        payload: { reservationId: payload.reservationId },
      });
    }
  }),
});

const systemDb = makeQueryDbVersion({ models: { reservation } });
export const reservations = makeService({
  definition: reservationsService,
  version: 1,
  models: { reservation },
  actors: {
    system: makeActor({
      definition: defineServiceActor({ name: 'system' }),
      version: 1,
      db: systemDb,
      selections: {
        reservation: systemDb.findMany(systemDb.models.reservation),
      },
      contracts: { Book },
    }),
  },

  contracts: { completeBooking },
});
const systemDb1 = makeQueryDbVersion({ models: { hold } });
export const inventory = makeService({
  definition: inventoryService,
  version: 1,
  models: { hold },
  actors: {
    system: makeActor({
      definition: defineServiceActor({ name: 'system' }),
      version: 1,
      db: systemDb1,
      selections: { hold: systemDb1.findMany(systemDb1.models.hold) },
      contracts: { Hold },
    }),
  },
});
