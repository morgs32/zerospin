import { makeActor } from '@zerospin/core/actor/makeActor';
import { upgradeActor } from '@zerospin/core/actor/upgradeActor';
import { AdapterRefused } from '@zerospin/core/contracts/AdapterRefused';
import { defineServiceContract } from '@zerospin/core/contracts/defineServiceContract';
import { makeContract } from '@zerospin/core/contracts/make/makeContract';
import { upgradeContract } from '@zerospin/core/contracts/make/upgradeContract';
import { makeIdentity } from '@zerospin/core/identity/makeIdentity';
import { makeQueryDbVersion } from '@zerospin/core/models/make/makeQueryDbVersion';
import {
  makeService,
  upgradeService,
} from '@zerospin/core/service/make/makeService';
import { defineServiceActor } from '@zerospin/core/serviceActor/defineServiceActor';
import { makeSystem } from '@zerospin/core/system/make/makeSystem/makeSystem';
import { primitives } from '@zerospin/shapes';
import * as Effect from 'effect/Effect';
import * as Schema from 'effect/Schema';
import { vi } from 'vitest';

import { reservationV1 } from '../../../../packages/system-worker/tests/declarations/models/reservationV1.ts';
import { reservationService } from '../../../../packages/system-worker/tests/declarations/services/reservationService.ts';

export function mixedDirectionReplay() {
  const models = { reservation: reservationV1 };
  const db = makeQueryDbVersion({ models });
  const reserveV1 = makeContract({
    definition: defineServiceContract('holdReservation'),
    version: 1,
    payload: {
      reservationId: primitives.id({ abbreviation: 'rsv' }),
      expiresAt: primitives.integer(),
    },
    operations: { create: reservationV1.operations.create },
    program: ({ payload, operations }) =>
      operations.create({
        resourceId: payload.reservationId,
        attributes: { expiresAt: payload.expiresAt },
      }),
  });
  const observeDown = vi.fn();
  const reserveV2 = upgradeContract({
    from: reserveV1,
    version: 2,
    payload: { expiresAt: null, holdUntil: primitives.integer() },
    up: ({ payload }) => ({
      reservationId: payload.reservationId,
      holdUntil: payload.expiresAt,
    }),
    down: input => {
      observeDown(input);
      const { identity, payload } = input;
      return identity?.bookingId === payload.reservationId
        ? { reservationId: payload.reservationId, expiresAt: payload.holdUntil }
        : AdapterRefused;
    },
    program: ({ payload, operations }) =>
      operations.create({
        resourceId: payload.reservationId,
        attributes: { expiresAt: payload.holdUntil },
      }),
  });
  const accessSchema = Schema.Struct({ station: Schema.String });
  const authenticate = () => Effect.die('Replay authenticated a booking clerk');
  const authorize = () => Effect.die('Replay authorized a booking clerk');
  const sourceActor = makeActor({
    definition: defineServiceActor({ name: 'bookingClerk' }),
    version: 1,
    db,
    authentication: {
      identity: makeIdentity({ selectionId: primitives.text() }),
      credentialsSchema: Schema.String,
      authenticate,
    },
    accessSchema,
    authorize,
    selections: { reservation: db.findMany(reservationV1) },
    contracts: { holdReservation: reserveV2 },
  });
  const observeStation = vi.fn();
  const receivingActor = upgradeActor({
    from: sourceActor,
    authentication: {
      ...sourceActor.authentication,
      identity: makeIdentity({
        ...sourceActor.authentication.identity,
        bookingId: primitives.text(),
      }),
    },
    up: {
      identity: ({ selectionId }) => ({ selectionId, bookingId: selectionId }),
    },
    contracts: { holdReservation: reserveV1 },
    guards: {
      holdReservation: ({ access }) =>
        Effect.gen(function* () {
          observeStation(yield* access.station);
        }),
    },
  });
  const sourceRelease = makeService({
    definition: reservationService,
    version: 1,
    models,
    actors: { bookingClerk: sourceActor },
  });
  const receivingRelease = upgradeService({
    rebuildFrom: sourceRelease,
    version: 2,
    actors: { bookingClerk: receivingActor },
  });
  const localSystem = makeSystem({
    name: 'shopping-mixed-direction-replay',
    aggregates: {},
    services: {
      reservations: { releases: { 1: sourceRelease, 2: receivingRelease } },
    },
  });
  return {
    sourceRelease,
    receivingRelease,
    receivingActor,
    localSystem,
    observeDown,
    observeStation,
  };
}
