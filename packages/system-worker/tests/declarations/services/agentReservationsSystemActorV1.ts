import { makeActor } from '@zerospin/core/actor/makeActor';
import { makeQueryDbVersion } from '@zerospin/core/models/make/makeQueryDbVersion';
import { defineServiceActor } from '@zerospin/core/serviceActor/defineServiceActor';

import { changeServiceReservationV1 } from '../contracts/service/changeServiceReservationV1.ts';
import { agentReservationV1 } from '../models/agentReservationV1.ts';

const db = makeQueryDbVersion({
  models: { agentReservation: agentReservationV1 },
});
export const agentReservationsSystemActorV1 = makeActor({
  definition: defineServiceActor({ name: 'system' }),
  version: 1,
  db,
  selections: {
    agentReservation: db.findMany(db.models.agentReservation),
  },
  contracts: {
    changeServiceReservation: changeServiceReservationV1,
  },
});
