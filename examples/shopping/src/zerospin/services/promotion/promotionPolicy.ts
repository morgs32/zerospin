import type { promotionReservationV1 } from './models/promotionReservation/PromotionReservationV1';

export const promotionCapacity = 100;
export const promotionDuration = 10 * 60 * 1000;

export function reservationExpiry(
  row: Pick<
    typeof promotionReservationV1.table.codec.Type,
    'status' | 'purchaseId' | 'expiresAt'
  >,
) {
  return row.status === 'reserved' && row.purchaseId === null
    ? row.expiresAt
    : null;
}
