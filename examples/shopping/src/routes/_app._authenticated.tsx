import { createFileRoute, Outlet } from '@tanstack/react-router';
import {
  SessionProvider,
  useConnectedAggregateSession,
  useConnectedServiceSession,
  useConnectedUser,
} from '@zerospin/react';
import { toast } from 'sonner';

import { applicationLayer } from '@/zerospin/applicationLayer';
import catalogWorkerUrl from '@/zerospin/catalog.worker?sharedworker&url';
import { catalogSessionDefinition } from '@/zerospin/catalogSessionDefinition';
import marketplaceWorkerUrl from '@/zerospin/marketplace.worker?sharedworker&url';
import { marketplaceSessionDefinition } from '@/zerospin/marketplaceSessionDefinition';
import shopperWorkerUrl from '@/zerospin/shopper.worker?sharedworker&url';
import { shopperSessionDefinition } from '@/zerospin/shopperSessionDefinition';

export const Route = createFileRoute('/_app/_authenticated')({
  component: ShoppingRoute,
});

function ShoppingRoute() {
  const user = useConnectedUser();
  if (!user) {
    return <output>Sign in online to use Shopping on this device.</output>;
  }
  return <ShoppingSessions aggregateId={user.userId} />;
}

function ShoppingSessions({ aggregateId }: { aggregateId: string }) {
  const shopper = useConnectedAggregateSession(
    shopperSessionDefinition,
    {
      sharedWorkerUrl: shopperWorkerUrl,
      layer: applicationLayer,
      aggregateId,
    },
    { onFailure: error => toast.error(error.message) },
  );
  const catalog = useConnectedServiceSession(
    catalogSessionDefinition,
    {
      sharedWorkerUrl: catalogWorkerUrl,
      layer: applicationLayer,
    },
    { onFailure: error => toast.error(error.message) },
  );
  const marketplace = useConnectedServiceSession(
    marketplaceSessionDefinition,
    {
      sharedWorkerUrl: marketplaceWorkerUrl,
      layer: applicationLayer,
    },
    { onFailure: error => toast.error(error.message) },
  );
  return (
    <SessionProvider session={shopper}>
      <SessionProvider session={catalog}>
        <SessionProvider session={marketplace}>
          <Outlet />
        </SessionProvider>
      </SessionProvider>
    </SessionProvider>
  );
}
