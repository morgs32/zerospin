import { useCallback, useSyncExternalStore } from 'react';

import type { IInferModelRow } from '@zerospin/core/models/types';
import { SessionReady, useLiveQuery, useSession } from '@zerospin/react';

import { OfflineBoundary } from './OfflineBoundary';

import { marketplaceSessionDefinition } from '@/zerospin/marketplaceSessionDefinition';
import { promotionReservationV1 } from '@/zerospin/services/marketplace/models/promotionReservation/PromotionReservationV1';
import {
  promotionReservationStatus,
  reservationExpiry,
} from '@/zerospin/services/marketplace/promotionPolicy';

interface IPromotionReservationStatusProps {
  reservationId: IInferModelRow<typeof promotionReservationV1>['id'];
  removing?: boolean;
}

export function PromotionReservationStatus(
  props: IPromotionReservationStatusProps,
) {
  const pending = props.removing
    ? 'Promotion removal pending.'
    : 'Promotion reservation pending.';
  return (
    <div className="space-y-1 text-sm">
      <OfflineBoundary unavailable={<output>{pending}</output>}>
        <SessionReady
          definition={marketplaceSessionDefinition}
          fallback={<output>{pending}</output>}
        >
          <ObservedReservationStatus {...props} pending={pending} />
        </SessionReady>
      </OfflineBoundary>
    </div>
  );
}

function ObservedReservationStatus({
  reservationId,
  removing = false,
  pending,
}: IPromotionReservationStatusProps & { pending: string }) {
  const session = useSession(marketplaceSessionDefinition);
  const { data: reservation } = useLiveQuery({
    session,
    key: reservationId,
    query: (db, id) =>
      db.findFirst(promotionReservationV1, { where: { id: { eq: id } } }),
  });
  const deadline = reservation ? reservationExpiry(reservation) : null;
  const subscribe = useCallback(
    (onDeadline: () => void) => {
      if (deadline === null || deadline <= Date.now()) return () => {};
      const timeout = setTimeout(onDeadline, deadline - Date.now());
      return () => clearTimeout(timeout);
    },
    [deadline],
  );
  const status = useSyncExternalStore(
    subscribe,
    () => reservation && promotionReservationStatus(reservation, Date.now()),
    () => reservation?.status,
  );

  if (!reservation || !status) {
    return <output>{pending}</output>;
  }

  const decision = {
    reserved: removing
      ? pending
      : reservation.expiresAt === null
        ? 'Promotion reservation granted.'
        : `Promotion reservation granted until ${new Date(reservation.expiresAt).toLocaleString()}.`,
    denied: 'Promotion reservation denied.',
    committed: 'Promotion committed to its purchase.',
    released: 'Promotion reservation released.',
    redeemed: 'Promotion redeemed with payment.',
    expired: 'Promotion reservation expired.',
  }[status];

  return (
    <div className="space-y-1">
      <p>
        <output>{decision}</output>
      </p>
      <a href={`/reservations/${reservationId}/status`}>
        Open current reservation status
      </a>
      <iframe
        key={`${reservationId}:${status}`}
        title="Current reservation status"
        src={`/reservations/${reservationId}/status`}
        className="h-12 w-full border-0"
      />
    </div>
  );
}
