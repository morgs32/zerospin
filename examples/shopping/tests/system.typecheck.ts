/** Compile-only checks for Agent grants, command results and selected rows. */
import { expectTypeOf } from '@effect/vitest';
import { makeAggregateSessionDefinition } from '@zerospin/browser';
import type { IInferCommandPayload, ISystemApi } from '@zerospin/sdk';
import { makeSystemHarness } from '@zerospin/sdk/testing';
import * as Effect from 'effect/Effect';

import { reservationsAgentV1 } from '../src/zerospin/agents/reservationsAgentV1.ts';
import { promotionReservationV1 } from '../src/zerospin/services/promotion/models/promotionReservation/PromotionReservationV1.ts';
import type { PromotionDecisionSchema } from '../src/zerospin/services/promotion/promotionDecision.ts';
import type { promotionServiceReleaseV1 } from '../src/zerospin/services/promotion/promotionServiceReleaseV1.ts';
import { shopperSessionDefinition } from '../src/zerospin/shopperSessionDefinition.ts';
import { system } from '../src/zerospin/system.ts';

import { promotion, promotionDb } from './shopping.ts';

export function agentReleaseInferenceExamples(api: ISystemApi) {
  expectTypeOf(system.services.promotion.agents.reservations).toEqualTypeOf<
    typeof reservationsAgentV1
  >();
  const schedule = reservationsAgentV1.commandSchedules.expireReservation;
  expectTypeOf(schedule.contract).toEqualTypeOf<
    typeof promotionServiceReleaseV1.contracts.expireReservation
  >();
  type IExpiry = IInferCommandPayload<typeof schedule.contract.payload>;
  expectTypeOf<IExpiry>().toEqualTypeOf<{
    readonly resourceId: `prv_${string}`;
    readonly dueAt: number;
  }>();
  const payload: IExpiry = { resourceId: 'prv_one', dueAt: 600000 };
  const expiry = { contractName: schedule.contract.commandName, payload };
  // @ts-expect-error An Agent schedule does not grant System execution.
  api.executeServiceCommand(system.services.promotion.releases[1], expiry);
}

export const systemHarnessExamples = Effect.gen(function* () {
  const harness = yield* makeSystemHarness({ system });
  const decision = yield* harness.push({
    ...promotion,
    id: 'cmd_reserve',
    contractVersion: 1,
    kind: 'actor',
    actorName: 'system',
    actorVersion: 1,
    origin: 'system',
    commandName: 'reservePromotion',
    payload: { id: 'prv_one', aggregateId: 'user_one', cartId: 'crt_one' },
  } as const);
  expectTypeOf(decision).toEqualTypeOf<typeof PromotionDecisionSchema.Type>();
  const reservation = yield* harness.systemApi.executeServiceQuery({
    ...promotion,
    query: promotionDb.findFirst(promotionReservationV1, {
      where: { id: { eq: decision.reservationId } },
    }),
  });
  if (reservation !== undefined) {
    expectTypeOf(reservation.expiresAt).toEqualTypeOf<number | null>();
    expectTypeOf(reservation.status).toEqualTypeOf<
      typeof PromotionDecisionSchema.Type.status
    >();
    // @ts-expect-error A selected reservation's status is not a number.
    const invalidStatus: number = reservation.status;
    void invalidStatus;
  }
});

export function shopperSessionDefinitionExamples() {
  const defineSession = makeAggregateSessionDefinition<typeof system>();
  defineSession(shopperSessionDefinition);
  // @ts-expect-error The user Aggregate release binds no Actor named stranger.
  defineSession({ ...shopperSessionDefinition, actorName: 'stranger' });
  defineSession({
    ...shopperSessionDefinition,
    contracts: {
      // @ts-expect-error The release grants addReleaseCartItem to the System only.
      addReleaseCartItem:
        system.aggregates.user.releases[3].actors.system.contracts
          .addReleaseCartItem,
    },
  });
}
