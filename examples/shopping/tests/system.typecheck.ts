/** Compile-only checks for Agent grants, command results and selected rows. */
import { expectTypeOf } from '@effect/vitest';
import { makeAggregateSessionDefinition } from '@zerospin/browser';
import { useSession } from '@zerospin/react';
import type { ICommandOutcome, IInferCommandPayload } from '@zerospin/sdk';
import type { ISystemApi } from '@zerospin/sdk/server';
import { makeSystemHarness } from '@zerospin/sdk/testing';
import * as Effect from 'effect/Effect';

import { reservationsAgentV1 } from '../src/zerospin/agents/reservationsAgentV1.ts';
import { promotionSessionDefinition } from '../src/zerospin/promotionSessionDefinition.ts';
import { promotionReservationV1 } from '../src/zerospin/services/promotion/models/promotionReservation/PromotionReservationV1.ts';
import type { PromotionDecisionSchema } from '../src/zerospin/services/promotion/promotionDecision.ts';
import type { promotionServiceReleaseV1 } from '../src/zerospin/services/promotion/promotionServiceReleaseV1.ts';
import { shopperSessionDefinition } from '../src/zerospin/shopperSessionDefinition.ts';
import { system } from '../src/zerospin/system.ts';

import { promotion, promotionDb } from './shopping.ts';

export function commandOutcomeExamples(
  outcome: ICommandOutcome<number, 'refused'>,
) {
  expectTypeOf(outcome.finalizedAt).toEqualTypeOf<Date>();
  if (outcome._tag === 'Success') {
    expectTypeOf(outcome.success).toEqualTypeOf<number>();
  } else {
    expectTypeOf(outcome.failure).toEqualTypeOf<'refused'>();
  }
}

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
  const service = api.getServiceApi(system.services.promotion.releases[1]);
  // @ts-expect-error An Agent schedule does not grant System execution.
  service.actors.system().expireReservation(payload);
}

export function checkoutAuthority(api: ISystemApi) {
  const promotion = api.getServiceApi(system.services.promotion.releases[1]);
  const shopper = promotion.actors.shopper({
    identity: { userId: 'user_one' },
    claims: {},
  });
  expectTypeOf<keyof typeof shopper>().toBeNever();
  expectTypeOf<keyof typeof promotionSessionDefinition.contracts>().toBeNever();
  const user = api.getAggregateApi(
    system.aggregates.user.releases[3],
    'user_one',
  );
  const systemActor = user.actors.system();
  expectTypeOf(systemActor).not.toHaveProperty('applyPromotionCommitment');
  expectTypeOf(systemActor).not.toHaveProperty('applyPaymentObservation');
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
  const { claimsSchema: _, ...shopper } = shopperSessionDefinition;
  defineSession(shopper);
  // @ts-expect-error The user Aggregate release binds no Actor named stranger.
  defineSession({ ...shopper, actorName: 'stranger' });
  defineSession({
    ...shopper,
    contracts: {
      // @ts-expect-error The release grants addReleaseCartItem to the System only.
      addReleaseCartItem:
        system.aggregates.user.releases[3].actors.system.contracts
          .addReleaseCartItem,
    },
  });
}

export function useReadySessionExamples() {
  const shopper = useSession(shopperSessionDefinition);
  const promotion = useSession(promotionSessionDefinition);
  expectTypeOf(shopper.identity).toEqualTypeOf<{ readonly userId: string }>();
  expectTypeOf(promotion.identity).toEqualTypeOf<{ readonly userId: string }>();
  expectTypeOf(shopper.aggregateId).toEqualTypeOf<string>();
  // @ts-expect-error Aggregate selection is fixed for this Session.
  shopper.aggregateId = 'another';
  // @ts-expect-error The Session owns its identity.
  shopper.identity = { userId: 'another' };
  // @ts-expect-error Verified fields are readonly.
  promotion.identity.userId = 'another';
  // @ts-expect-error Services have no Aggregate address.
  promotion.aggregateId;
}
