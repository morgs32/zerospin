import * as Schema from 'effect/Schema';

export const halfOffPromotion = 'half-off';
export const PromotionSchema = Schema.Literal(halfOffPromotion);
export const promotionCapacity = 100;
export const promotionDuration = 10 * 60 * 1000;
export const reservationStatuses = [
  'reserved',
  'denied',
  'committed',
  'released',
  'redeemed',
  'expired',
] as const;

export function halfOffDiscount(subtotal: number) {
  return Math.floor(subtotal / 2);
}

interface IReservationTiming {
  readonly status: (typeof reservationStatuses)[number];
  readonly expiresAt: number | null;
}

export function reservationExpiry(row: IReservationTiming) {
  return row.status === 'reserved' ? row.expiresAt : null;
}

export function promotionReservationStatus(
  row: IReservationTiming,
  now: number,
) {
  if (row.status !== 'reserved') return row.status;
  return row.expiresAt !== null && now < row.expiresAt ? 'reserved' : 'expired';
}

export function promotionUsesWhere(
  promotion: typeof halfOffPromotion,
  now: number,
) {
  return {
    promotion: { eq: promotion },
    OR: [
      { status: { in: ['committed' as const, 'redeemed' as const] } },
      { status: { eq: 'reserved' as const }, expiresAt: { gt: now } },
    ],
  };
}
