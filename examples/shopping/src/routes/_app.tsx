import { StrictMode, useEffect, useState } from 'react';

import { ClerkProvider, useSession as useClerkSession } from '@clerk/react';
import {
  createFileRoute,
  Navigate,
  Outlet,
  useLocation,
  useRouter,
} from '@tanstack/react-router';
import { makeZerospinError } from '@zerospin/error';
import { ZerospinErrorPage } from '@zerospin/error-boundary/ZerospinErrorPage';
import {
  clearConnectedUser,
  ConnectedUserProvider,
  loadDevtools,
} from '@zerospin/react';
import * as Effect from 'effect/Effect';
import { toast, Toaster } from 'sonner';

import { useIsOffline } from '@/hooks/useIsOffline';
import { signInReturnTo } from '@/signInReturnTo';

const clerkPublishableKey = import.meta.env.VITE_CLERK_PUBLISHABLE_KEY;

export const Route = createFileRoute('/_app')({
  component: ShoppingApp,
  errorComponent: ShoppingErrorPage,
});

function ShoppingApp() {
  const router = useRouter();
  const offline = useIsOffline();
  const authPage = useLocation({
    select: location => /^\/(?:signin|signup)(?:\/|$)/.test(location.pathname),
  });

  useEffect(() => {
    void loadDevtools();
    if (import.meta.env.PROD && 'serviceWorker' in navigator) {
      void navigator.serviceWorker
        .register('/shopping-offline.js', { type: 'module' })
        .catch(() => {
          toast.error('Shopping could not install its offline shell.');
        });
    }
  }, []);

  if (offline === undefined) return <output>Opening Shopping…</output>;
  if (offline) {
    if (authPage) {
      return <p>Sign in online to use Shopping.</p>;
    }
    return (
      <>
        <ConnectedUserProvider>
          <Outlet />
        </ConnectedUserProvider>
        <Toaster />
      </>
    );
  }

  if (!clerkPublishableKey) {
    throw new Error('Set VITE_CLERK_PUBLISHABLE_KEY for the shopping app.');
  }

  return (
    <StrictMode>
      <ClerkProvider
        publishableKey={clerkPublishableKey}
        signInUrl="/signin"
        signUpUrl="/signup"
        signInFallbackRedirectUrl="/"
        signUpFallbackRedirectUrl="/"
        routerPush={href =>
          router.navigate({
            href,
            reloadDocument: signInReturnTo(href).startsWith('/reservations/'),
          })
        }
        routerReplace={href =>
          router.navigate({
            href,
            replace: true,
            reloadDocument: signInReturnTo(href).startsWith('/reservations/'),
          })
        }
      >
        <OnlineShopping authPage={authPage} />
        <Toaster />
      </ClerkProvider>
    </StrictMode>
  );
}

function OnlineShopping({ authPage }: { authPage: boolean }) {
  const { session, isLoaded } = useClerkSession();
  if (!isLoaded || session === undefined) {
    return <output>Opening Shopping…</output>;
  }
  if (session === null) return <SignedOutShopping authPage={authPage} />;
  const getCredentials = () =>
    Effect.tryPromise({
      try: () => session.getToken(),
      catch: () => makeZerospinError('clerk-session-unavailable'),
    }).pipe(
      Effect.flatMap(token =>
        token === null
          ? Effect.fail(makeZerospinError('clerk-session-unavailable'))
          : Effect.succeed({ token }),
      ),
    );
  return (
    <ConnectedUserProvider auth={{ userId: session.user.id, getCredentials }}>
      <Outlet />
    </ConnectedUserProvider>
  );
}

function SignedOutShopping({ authPage }: { authPage: boolean }) {
  const href = useLocation({ select: location => location.href });
  const [cleared, setCleared] = useState(false);
  const [failure, setFailure] = useState<Error>();
  useEffect(() => {
    let mounted = true;
    void clearConnectedUser().then(
      () => {
        if (mounted) setCleared(true);
      },
      error => {
        if (mounted) {
          setFailure(error instanceof Error ? error : new Error(String(error)));
        }
      },
    );
    return () => {
      mounted = false;
    };
  }, []);
  if (failure) throw failure;
  if (!cleared) return null;
  return authPage ? (
    <Outlet />
  ) : (
    <Navigate
      to="/signin/$"
      params={{ _splat: '' }}
      search={{ redirect_url: signInReturnTo(href) }}
      replace
    />
  );
}

function ShoppingErrorPage({ error }: { error: unknown }) {
  return (
    <ZerospinErrorPage
      error={error}
      retryLabel="Reload page"
      onRetry={() => window.location.reload()}
      defaultDetailsOpen={import.meta.env.DEV}
    />
  );
}
