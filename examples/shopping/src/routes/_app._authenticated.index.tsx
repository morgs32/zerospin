import { createFileRoute } from '@tanstack/react-router';
import { SessionReady } from '@zerospin/react';

import { CheckoutHistory } from '@/components/CheckoutHistory';
import { Navbar } from '@/components/Navbar';
import { OfflineBoundary } from '@/components/OfflineBoundary';
import { ProductList } from '@/components/ProductList';
import { ShoppingCartSidebar } from '@/components/ShoppingCartSidebar';
import { SidebarInset, SidebarProvider } from '@/components/ui/sidebar';
import { catalogSessionDefinition } from '@/zerospin/catalogSessionDefinition';
import { shopperSessionDefinition } from '@/zerospin/shopperSessionDefinition';

export const Route = createFileRoute('/_app/_authenticated/')({
  component: ShoppingRoute,
});

function ShoppingRoute() {
  return (
    <SidebarProvider defaultOpen className="[--sidebar-width:22rem]">
      <SidebarInset>
        <Navbar />
        <div className="flex flex-1 flex-col gap-8 bg-muted/30 p-6">
          <OfflineBoundary
            unavailable={<output>Catalog isn’t available offline.</output>}
          >
            <SessionReady
              definition={catalogSessionDefinition}
              fallback={<p>Opening catalog…</p>}
            >
              <ProductList />
            </SessionReady>
          </OfflineBoundary>
          <CheckoutHistory />
        </div>
      </SidebarInset>
      <OfflineBoundary
        unavailable={<output>Cart isn’t available offline.</output>}
      >
        <SessionReady
          definition={shopperSessionDefinition}
          fallback={<p>Opening cart…</p>}
        >
          <ShoppingCartSidebar />
        </SessionReady>
      </OfflineBoundary>
    </SidebarProvider>
  );
}
