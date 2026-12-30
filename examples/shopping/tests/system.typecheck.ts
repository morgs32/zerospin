/** Compile-only checks for Agent grants, command results and selected rows. */
import { expectTypeOf } from '@effect/vitest';
import { makeAggregateSessionDefinition } from '@zerospin/browser';
import { useSession } from '@zerospin/react';
import type { ICommandOutcome, IInferCommandPayload } from '@zerospin/sdk';
import type { ISystemApi } from '@zerospin/sdk/server';
import { makeSystemHarness } from '@zerospin/sdk/testing';
import * as Effect from 'effect/Effect';

import { reservationsAgentV1 } from '../src/zerospin/agents/reservationsAgentV1.ts';
import { marketplaceSessionDefinition } from '../src/zerospin/marketplaceSessionDefinition.ts';
import type { marketplaceServiceReleaseV1 } from '../src/zerospin/services/marketplace/marketplaceServiceReleaseV1.ts';
import { promotionReservationV1 } from '../src/zerospin/services/marketplace/models/promotionReservation/PromotionReservationV1.ts';
import { shopperSessionDefinition } from '../src/zerospin/shopperSessionDefinition.ts';
import { system } from '../src/zerospin/system.ts';

import { marketplace, marketplaceDb, selection } from './shopping.ts';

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
  expectTypeOf(system.services.marketplace.agents.reservations).toEqualTypeOf<
    typeof reservationsAgentV1
  >();
  const schedule = reservationsAgentV1.commandSchedules.expireReservation;
  expectTypeOf(schedule.contract).toEqualTypeOf<
    typeof marketplaceServiceReleaseV1.scheduled.expireReservation
  >();
  expectTypeOf<
    typeof marketplaceServiceReleaseV1.contracts
  >().not.toHaveProperty('expireReservation');
  type IExpiry = IInferCommandPayload<typeof schedule.contract.payload>;
  expectTypeOf<IExpiry>().toEqualTypeOf<{
    readonly resourceId: `prv_${string}`;
    readonly dueAt: number;
  }>();
  const payload: IExpiry = { resourceId: 'prv_one', dueAt: 600000 };
  const service = api.getServiceApi(system.services.marketplace.releases[1]);
  // @ts-expect-error An Agent schedule does not grant System execution.
  service.actors.system().expireReservation(payload);
}

export function checkoutAuthority(api: ISystemApi) {
  const service = api.getServiceApi(system.services.marketplace.releases[1]);
  const shopper = service.actors.shopper({
    identity: { userId: 'user_one' },
    claims: {},
  });
  expectTypeOf<keyof typeof shopper>().toBeNever();
  type IMarketplaceSession = typeof marketplaceSessionDefinition;
  expectTypeOf<
    IMarketplaceSession['serviceName']
  >().toEqualTypeOf<'marketplace'>();
  expectTypeOf<IMarketplaceSession['serviceVersion']>().toEqualTypeOf<1>();
  expectTypeOf<IMarketplaceSession['actorName']>().toEqualTypeOf<'shopper'>();
  expectTypeOf<IMarketplaceSession['actorVersion']>().toEqualTypeOf<1>();
  expectTypeOf<
    IMarketplaceSession['models']['promotionReservation']
  >().toEqualTypeOf<typeof promotionReservationV1>();
  expectTypeOf<keyof IMarketplaceSession['contracts']>().toBeNever();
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
    ...marketplace,
    id: 'cmd_reserve',
    contractVersion: 1,
    kind: 'actor',
    actorName: 'system',
    actorVersion: 1,
    origin: 'system',
    commandName: 'reservePromotion',
    payload: { ...selection, userId: 'user_one' },
  } as const);
  expectTypeOf(decision).toEqualTypeOf<{
    readonly reservationId: `prv_${string}`;
    readonly status:
      | 'reserved'
      | 'denied'
      | 'committed'
      | 'released'
      | 'redeemed'
      | 'expired';
    readonly expiresAt: number | null;
  }>();
  const reservation = yield* harness.systemApi.executeServiceQuery({
    ...marketplace,
    query: marketplaceDb.findFirst(promotionReservationV1, {
      where: { id: { eq: decision.reservationId } },
    }),
  });
  if (reservation !== undefined) {
    expectTypeOf(reservation.expiresAt).toEqualTypeOf<number | null>();
    expectTypeOf(reservation.status).toEqualTypeOf<typeof decision.status>();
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
  const market = useSession(marketplaceSessionDefinition);
  expectTypeOf(shopper.identity).toEqualTypeOf<{ readonly userId: string }>();
  expectTypeOf(market.identity).toEqualTypeOf<{ readonly userId: string }>();
  expectTypeOf(shopper.aggregateId).toEqualTypeOf<string>();
  // @ts-expect-error Aggregate selection is fixed for this Session.
  shopper.aggregateId = 'another';
  // @ts-expect-error The Session owns its identity.
  shopper.identity = { userId: 'another' };
  // @ts-expect-error Verified fields are readonly.
  market.identity.userId = 'another';
  // @ts-expect-error Services have no Aggregate address.
  market.aggregateId;
}
