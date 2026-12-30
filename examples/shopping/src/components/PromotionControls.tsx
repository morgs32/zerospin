import {
  makeAggregateSessionModelId,
  stageAggregateSessionCommand,
  useLiveQuery,
  useSession,
  validateAggregateSessionCommand,
} from '@zerospin/react';

import { PromotionReservationStatus } from './PromotionReservationStatus';
import { Button } from './ui/button';

import { cartV1 } from '@/zerospin/aggregates/user/models/cart/CartV1';
import { promotionReservationV1 } from '@/zerospin/services/marketplace/models/promotionReservation/PromotionReservationV1';
import { halfOffPromotion } from '@/zerospin/services/marketplace/promotionPolicy';
import { shopperSessionDefinition } from '@/zerospin/shopperSessionDefinition';

export function PromotionControls() {
  const session = useSession(shopperSessionDefinition);
  const { data: cart } = useLiveQuery({
    session,
    query: db => db.findFirst(cartV1),
  });

  if (!cart) return null;

  const promotion = cart.promotion;
  const reservationId =
    promotion?.reservationId ?? cart.lastRemovedReservationId;
  const applyRefused =
    !promotion &&
    validateAggregateSessionCommand({
      session,
      contractName: 'applyPromotion',
      payload: {
        cartId: cart.id,
        promotion: halfOffPromotion,
        reservationId: 'prv_preview',
      },
    })._tag === 'Failure';

  return (
    <section className="space-y-2 rounded-md border p-3">
      <p className="font-medium">50% promotion</p>
      <p className="text-muted-foreground text-xs">
        Limited to 100 lifetime uses. A reservation lasts ten minutes from
        grant.
      </p>
      {promotion ? (
        <Button
          variant="outline"
          size="sm"
          onClick={() =>
            stageAggregateSessionCommand({
              session,
              contractName: 'removePromotion',
              payload: { cartId: cart.id },
            })
          }
        >
          Remove promotion
        </Button>
      ) : (
        <Button
          variant="outline"
          size="sm"
          disabled={applyRefused}
          onClick={() =>
            stageAggregateSessionCommand({
              session,
              contractName: 'applyPromotion',
              payload: {
                cartId: cart.id,
                promotion: halfOffPromotion,
                reservationId: makeAggregateSessionModelId({
                  session,
                  model: promotionReservationV1,
                }),
              },
            })
          }
        >
          Apply promotion
        </Button>
      )}
      {reservationId ? (
        <PromotionReservationStatus
          reservationId={reservationId}
          removing={promotion === null}
        />
      ) : null}
    </section>
  );
}
