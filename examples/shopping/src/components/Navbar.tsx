import { useClerk, useSessionList } from '@clerk/react';
import { Link } from '@tanstack/react-router';
import { clearConnectedUser } from '@zerospin/react';
import { ShoppingCart } from 'lucide-react';
import { toast } from 'sonner';

import { Button } from '@/components/ui/button';
import {
  Sheet,
  SheetClose,
  SheetContent,
  SheetTitle,
  SheetTrigger,
} from '@/components/ui/sheet';
import { useSidebar } from '@/components/ui/sidebar';
import { useIsOffline } from '@/hooks/useIsOffline';
import { cn } from '@/lib/utils';

export function Navbar({ className }: { className?: string }) {
  const offline = useIsOffline();
  const { toggleSidebar } = useSidebar();

  return (
    <nav
      className={cn(
        'flex h-14 items-center justify-between gap-4 border-b bg-background/80 px-4 backdrop-blur-sm md:px-6',
        className,
      )}
    >
      <Link
        to="/"
        className="text-lg font-semibold tracking-tight hover:opacity-80"
      >
        Zerospin Shopping
      </Link>
      <div className="flex items-center gap-2">
        <Button
          type="button"
          variant="outline"
          size="icon"
          className="shrink-0"
          aria-label="Open cart"
          onClick={() => {
            toggleSidebar();
          }}
        >
          <ShoppingCart className="size-4" />
        </Button>
        {offline ? (
          <Button
            variant="outline"
            onClick={() =>
              void clearConnectedUser().catch(error =>
                toast.error(error.message),
              )
            }
          >
            Remove offline access
          </Button>
        ) : (
          <OnlineAccountControls />
        )}
      </div>
    </nav>
  );
}

function OnlineAccountControls() {
  const clerk = useClerk();
  const { sessions, setActive } = useSessionList();
  const signOut = () => {
    void clearConnectedUser()
      .then(() => clerk.signOut({ redirectUrl: '/signin' }))
      .catch(error => {
        // The origin-wide clear can already have retired this navbar. Toaster lives outside the user gate.
        toast.error(error.message, {
          duration: Infinity,
          action: { label: 'Retry sign-out', onClick: signOut },
        });
      });
  };
  return (
    <Sheet>
      <SheetTrigger render={<Button variant="outline" />}>Account</SheetTrigger>
      <SheetContent className="p-6">
        <SheetTitle>Account</SheetTitle>
        <SheetClose
          render={<Button variant="outline" />}
          onClick={() => clerk.openUserProfile()}
        >
          Manage account
        </SheetClose>
        <SheetClose
          render={<Button variant="outline" />}
          onClick={() => clerk.openSignIn()}
        >
          Add account
        </SheetClose>
        {sessions
          ?.filter(
            session =>
              session.status === 'active' &&
              session.user !== null &&
              session.id !== clerk.session?.id,
          )
          .map(session => (
            <Button
              key={session.id}
              variant="outline"
              onClick={() =>
                void setActive({ session: session.id }).catch(error =>
                  toast.error(error.message),
                )
              }
            >
              Switch to{' '}
              {session.user?.fullName ??
                session.user?.primaryEmailAddress?.emailAddress ??
                session.user?.id}
            </Button>
          ))}
        <Button variant="outline" onClick={signOut}>
          Sign out
        </Button>
      </SheetContent>
    </Sheet>
  );
}
