import { ClerkProvider, SignIn, useAuth, UserButton } from '@clerk/react';
import { createRoot } from 'react-dom/client';

import { routes } from './routes.ts';

function TeamFiles() {
  const { isLoaded, isSignedIn } = useAuth();
  if (!isLoaded) return <p>Loading sign-in…</p>;
  if (!isSignedIn) return <SignIn routing="hash" />;

  return (
    <>
      <UserButton />
      <h1>Team Red files</h1>
      <p>
        <a
          href={routes.teamAttachment.href({
            teamId: 'red',
            assetId: 'sample.txt',
          })}
        >
          Open sample text
        </a>
      </p>
      <a
        href={routes.teamAttachment.href({
          teamId: 'red',
          assetId: 'sample.png',
        })}
      >
        <img
          src={routes.teamAttachment.href({
            teamId: 'red',
            assetId: 'sample.png',
          })}
          alt="Team Red sample"
          width="96"
          height="64"
        />
      </a>
    </>
  );
}

const publishableKey = import.meta.env.VITE_CLERK_PUBLISHABLE_KEY;
createRoot(document.getElementById('app')!).render(
  publishableKey ? (
    <ClerkProvider publishableKey={publishableKey}>
      <TeamFiles />
    </ClerkProvider>
  ) : (
    <p>Set VITE_CLERK_PUBLISHABLE_KEY to sign in.</p>
  ),
);
