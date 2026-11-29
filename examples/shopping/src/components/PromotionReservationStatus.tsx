import type { IInferModelRow } from '@zerospin/core/models/types';
import {
  SessionProvider,
  SessionReady,
  useConnectedServiceSession,
  useLiveQuery,
  useSession,
} from '@zerospin/react';
import { toast } from 'sonner';

import { OfflineBoundary } from './OfflineBoundary';

import type { purchaseV1 } from '@/zerospin/aggregates/user/models/purchase/PurchaseV1';
import { applicationLayer } from '@/zerospin/applicationLayer';
import promotionWorkerUrl from '@/zerospin/promotion.worker?sharedworker&url';
import { promotionSessionDefinition } from '@/zerospin/promotionSessionDefinition';
import type { promotionReservationV1 } from '@/zerospin/services/promotion/models/promotionReservation/PromotionReservationV1';

interface IPromotionReservationStatusProps {
  reservationId: IInferModelRow<typeof promotionReservationV1>['id'];
  purchaseId?: IInferModelRow<typeof purchaseV1>['id'];
}

export function PromotionReservationStatus(
  props: IPromotionReservationStatusProps,
) {
  const session = useConnectedServiceSession(
    promotionSessionDefinition,
    {
      sharedWorkerUrl: promotionWorkerUrl,
      layer: applicationLayer,
    },
    { onFailure: error => toast.error(error.message) },
  );
  return (
    <SessionProvider session={session}>
      <div className="space-y-1 text-sm">
        <OfflineBoundary
          unavailable={
            <output>Reservation status isn’t available offline.</output>
          }
        >
          <SessionReady
            definition={promotionSessionDefinition}
            fallback={
              <p className="text-muted-foreground">
                Opening reservation observation…
              </p>
            }
          >
            <ObservedReservationStatus {...props} />
          </SessionReady>
        </OfflineBoundary>
      </div>
    </SessionProvider>
  );
}

function ObservedReservationStatus(props: IPromotionReservationStatusProps) {
  const { reservationId, purchaseId } = props;
  const session = useSession(promotionSessionDefinition);
  const { data: reservation } = useLiveQuery({
    session,
    key: reservationId,
    query: (db, id) =>
      db.query.promotionReservation.findFirst({ where: { id: { eq: id } } }),
  });

  if (!reservation) {
    return (
      <output className="text-muted-foreground">
        No reservation decision observed.
      </output>
    );
  }

  const decision = {
    reserved:
      reservation.expiresAt === null
        ? 'Promotion reservation held.'
        : `Promotion reservation held until ${new Date(reservation.expiresAt).toLocaleString()}.`,
    denied: 'Promotion unavailable for this application.',
    committed: 'Promotion committed to its purchase.',
    released: 'Promotion reservation released.',
    redeemed: 'Promotion redeemed with payment.',
  }[reservation.status];

  return (
    <div className="space-y-1" role="status">
      <p>{decision}</p>
      <a href={`/reservations/${reservationId}/status`}>
        Open current reservation status
      </a>
      <iframe
        title="Current reservation status"
        src={`/reservations/${reservationId}/status`}
        className="h-12 w-full border-0"
      />
      {purchaseId &&
      reservation.purchaseId !== null &&
      reservation.purchaseId !== purchaseId ? (
        <p className="text-muted-foreground">
          This reservation belongs to a different purchase.
        </p>
      ) : null}
    </div>
  );
}
