import { useEffect, useState, type ReactNode } from 'react';

import { Button } from '@base-ui/react/button';
import {
  ClerkProvider,
  SignIn,
  useClerk,
  useSession as useClerkSession,
} from '@clerk/react';
import { CatchBoundary, createFileRoute } from '@tanstack/react-router';
import { makeZerospinError } from '@zerospin/error';
import { uploadFile } from '@zerospin/media-library/browser';
import {
  clearConnectedUser,
  ConnectedUserProvider,
  makeAggregateSessionModelId,
  SessionProvider,
  SessionReady,
  stageAggregateSessionCommand,
  useConnectedAggregateSession,
  useConnectedServiceSession,
  useConnectedUser,
  useLiveQuery,
  useSession,
} from '@zerospin/react';
import * as Effect from 'effect/Effect';

import { InvitationInbox } from '../InvitationInbox.tsx';
import { routes } from '../routes.ts';
import '../invitations.css';
import { TeamInvitations } from '../TeamInvitations.tsx';
// oxlint-disable-next-line import/default -- Vite emits a URL for this SharedWorker.
import adminWorker from '../zerospin/admin.worker?sharedworker&url';
import { adminSession } from '../zerospin/adminSession.ts';
import { layer } from '../zerospin/browserLayer.ts';
// oxlint-disable-next-line import/default -- Vite emits a URL for this SharedWorker.
import libraryWorker from '../zerospin/library.worker?sharedworker&url';
import { librarySession } from '../zerospin/librarySession.ts';
import { assetV1 } from '../zerospin/models/assetV1.ts';
import { messageV1 } from '../zerospin/models/messageV1.ts';
import { teamAdminV1 } from '../zerospin/models/teamAdminV1.ts';
// oxlint-disable-next-line import/default -- Vite emits a URL for this SharedWorker.
import teamWorker from '../zerospin/team.worker?sharedworker&url';
import { teamSession } from '../zerospin/teamSession.ts';
// oxlint-disable-next-line import/default -- Vite emits a URL for this SharedWorker.
import usersWorker from '../zerospin/users.worker?sharedworker&url';
import { usersSession } from '../zerospin/usersSession.ts';

export const Route = createFileRoute('/')({ ssr: false, component: App });
function App() {
  // A cold offline start needs Clerk on reconnect. Keep existing Sessions
  // mounted when connectivity drops so they can still stage commands.
  const [canSignIn, setCanSignIn] = useState(() => navigator.onLine);
  useEffect(() => {
    if (canSignIn) return;
    const reconnect = () => setCanSignIn(true);
    window.addEventListener('online', reconnect);
    if (navigator.onLine) reconnect();
    return () => window.removeEventListener('online', reconnect);
  }, [canSignIn]);
  const key = import.meta.env.VITE_CLERK_PUBLISHABLE_KEY;
  if (!key) return <output>Set VITE_CLERK_PUBLISHABLE_KEY to sign in.</output>;
  if (!canSignIn) {
    return (
      <ConnectedUserProvider>
        <TeamChooser />
      </ConnectedUserProvider>
    );
  }
  return (
    <ClerkProvider publishableKey={key}>
      <SignedInApp />
    </ClerkProvider>
  );
}
function SignedInApp() {
  const clerk = useClerk();
  const { session, isLoaded } = useClerkSession();
  const [signOutFailed, setSignOutFailed] = useState(false);
  if (!isLoaded || session === undefined) {
    return <output>Loading sign-in…</output>;
  }
  if (!session) return <SignedOut />;
  async function signOut() {
    try {
      setSignOutFailed(false);
      // Clear offline access before Clerk redirects away from this account.
      await clearConnectedUser();
      await clerk.signOut({ redirectUrl: '/' });
    } catch {
      setSignOutFailed(true);
    }
  }
  const getCredentials = () =>
    Effect.tryPromise({
      try: async () => {
        const token = await session.getToken();
        if (!token) throw new Error('Sign in to continue');
        return { token };
      },
      catch: () => makeZerospinError('clerk-session-unavailable'),
    });
  return (
    <>
      {signOutFailed && (
        <p role="alert">
          Could not sign out. <Button onClick={signOut}>Retry sign-out</Button>
        </p>
      )}
      <ConnectedUserProvider auth={{ userId: session.user.id, getCredentials }}>
        <TeamChooser
          onlineControls={
            <>
              <Button
                className="secondary"
                onClick={() => clerk.openUserProfile()}
              >
                Account
              </Button>
              <Button className="secondary" onClick={signOut}>
                Sign out
              </Button>
            </>
          }
        />
      </ConnectedUserProvider>
    </>
  );
}
function SignedOut() {
  const [cleared, setCleared] = useState(false);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    // Also retire a session ended in another tab or by Clerk.
    void clearConnectedUser().then(
      () => setCleared(true),
      () => setFailed(true),
    );
  }, []);
  if (failed) {
    return (
      <p role="alert">
        Could not clear offline access.{' '}
        <Button onClick={() => window.location.reload()}>Retry</Button>
      </p>
    );
  }
  return cleared ? <SignIn routing="hash" /> : null;
}

function TeamChooser({ onlineControls }: { onlineControls?: ReactNode }) {
  const user = useConnectedUser();
  const [error, setError] = useState('');
  const users = useConnectedServiceSession(
    usersSession,
    user && { layer, sharedWorkerUrl: usersWorker },
    { onFailure: e => setError(e.message) },
  );
  const [{ teamId, attempt }, setSelection] = useState(() => ({
    teamId:
      new URLSearchParams(window.location.search).get('team') === 'blue'
        ? 'blue'
        : 'red',
    attempt: 0,
  }));
  if (!user) return <output>Sign in online to open Team Chatroom.</output>;

  // Retry denied access on a new selection. Keep a live chat and its draft keyed by Team.
  function openTeam(id: string) {
    setSelection({ teamId: id, attempt: attempt + 1 });
  }

  return (
    <main className="chatroom">
      <header>
        <h1>Team Chatroom</h1>
        <label>
          Team{' '}
          <select
            value={teamId}
            onChange={event => openTeam(event.target.value)}
          >
            <option value="red">Red</option>
            <option value="blue">Blue</option>
            {teamId !== 'red' && teamId !== 'blue' && (
              <option value={teamId}>{teamId}</option>
            )}
          </select>
        </label>
        {onlineControls ?? (
          <Button
            className="secondary"
            onClick={() => window.location.reload()}
          >
            Reconnect
          </Button>
        )}
      </header>
      <aside>
        <div className="account">
          Your user ID <code>{user.userId}</code>
        </div>
        <h2>Invitations</h2>
        {users.error ? (
          <p role="alert">
            {users.error.message}{' '}
            <Button
              className="secondary"
              onClick={() => window.location.reload()}
            >
              Reload
            </Button>
          </p>
        ) : (
          <SessionProvider session={users}>
            {error && <p role="alert">{error}</p>}
            <SessionReady
              definition={usersSession}
              fallback={<p>Opening invitations…</p>}
            >
              <InvitationInbox
                onOpenTeam={openTeam}
                clearError={() => setError('')}
              />
            </SessionReady>
          </SessionProvider>
        )}
      </aside>
      <section>
        <CatchBoundary
          getResetKey={() => attempt}
          errorComponent={({ error, reset }) => (
            <p role="alert">
              {error instanceof Error &&
              error.message === 'session-access-revoked'
                ? 'You don’t have access to Team ' + teamId + '.'
                : 'Could not open Team ' + teamId + '.'}{' '}
              <Button className="secondary" onClick={reset}>
                Retry
              </Button>
            </p>
          )}
        >
          <Sessions key={teamId} teamId={teamId} userId={user.userId} />
        </CatchBoundary>
      </section>
    </main>
  );
}
interface ISessionProps {
  teamId: string;
  userId: string;
}
function Sessions({ teamId, userId }: ISessionProps) {
  const [error, setError] = useState('');
  const team = useConnectedAggregateSession(
    teamSession,
    { layer, aggregateId: teamId, sharedWorkerUrl: teamWorker },
    { onFailure: e => setError(e.message) },
  );
  const library = useConnectedAggregateSession(
    librarySession,
    { layer, aggregateId: userId, sharedWorkerUrl: libraryWorker },
    { onFailure: e => setError(e.message) },
  );
  return (
    <SessionProvider session={team}>
      {error && <p role="alert">{error}</p>}
      <SessionReady
        definition={teamSession}
        fallback={<p>Opening Team messages…</p>}
      >
        <Administration teamId={teamId} userId={userId} />
        {library.error ? (
          <p role="alert">{library.error.message}</p>
        ) : (
          <SessionProvider session={library}>
            <SessionReady
              definition={librarySession}
              fallback={<p>Opening your files…</p>}
            >
              <Chat teamId={teamId} />
            </SessionReady>
          </SessionProvider>
        )}
      </SessionReady>
    </SessionProvider>
  );
}
function Administration({ teamId, userId }: ISessionProps) {
  const team = useSession(teamSession);
  const { data: role } = useLiveQuery({
    session: team,
    key: userId,
    query: (db, id) =>
      db.findFirst(teamAdminV1, { where: { userId: { eq: id } } }),
  });
  const [error, setError] = useState('');
  const admin = useConnectedAggregateSession(
    adminSession,
    role && { layer, aggregateId: teamId, sharedWorkerUrl: adminWorker },
    { onFailure: e => setError(e.message) },
  );
  if (!role) return null;
  if (admin.error) return <p role="alert">{admin.error.message}</p>;
  return (
    <SessionProvider session={admin}>
      {error && <p role="alert">{error}</p>}
      <SessionReady
        definition={adminSession}
        fallback={<p>Opening team invitations…</p>}
      >
        <TeamInvitations clearError={() => setError('')} />
      </SessionReady>
    </SessionProvider>
  );
}
function Chat({ teamId }: { teamId: string }) {
  const team = useSession(teamSession),
    library = useSession(librarySession);
  const { data: assets } = useLiveQuery({
    session: library,
    query: db => db.findMany(assetV1),
  });
  const { data: messages } = useLiveQuery({
    session: team,
    query: db =>
      db.findMany(messageV1, {
        with: { attachments: { orderBy: { position: 'asc' } } },
      }),
  });
  const [body, setBody] = useState(''),
    [selection, setSelection] = useState<string[]>([]),
    [error, setError] = useState('');
  const [upload, setUpload] = useState<{ file: File; assetId: string }>();
  const [uploading, setUploading] = useState(false);
  return (
    <>
      <h2>Messages</h2>
      <ul className="messages">
        {messages?.map(message => (
          <li key={message.id}>
            <strong>{message.senderUserId}</strong> {message.body}
            <ul>
              {message.attachments.map(attachment => (
                <li key={attachment.id}>
                  {attachment.status === 'ready' ? (
                    <a
                      href={routes.teamAttachment.href({
                        teamId,
                        assetId: attachment.id,
                      })}
                    >
                      {attachment.originalAssetId}
                    </a>
                  ) : (
                    attachment.originalAssetId + ' (' + attachment.status + ')'
                  )}
                </li>
              ))}
            </ul>
          </li>
        ))}
      </ul>
      <h2>Your files</h2>
      <label>
        Upload a file{' '}
        <input
          type="file"
          accept="image/png,text/plain"
          onChange={event => {
            const file = event.target.files?.[0];
            setUpload(
              file ? { file, assetId: crypto.randomUUID() } : undefined,
            );
          }}
        />
      </label>
      <Button
        disabled={!upload || uploading}
        onClick={async () => {
          if (!upload) return;
          setError('');
          setUploading(true);
          try {
            await uploadFile(routes.personalUpload.href(), upload);
            setUpload(undefined);
          } catch (cause) {
            setError(cause instanceof Error ? cause.message : 'Upload failed');
          } finally {
            setUploading(false);
          }
        }}
      >
        Upload
      </Button>
      <form
        className="composer"
        onSubmit={event => {
          event.preventDefault();
          if (!body.trim()) return;
          const staged = stageAggregateSessionCommand({
            session: team,
            contractName: 'sendMessage',
            payload: {
              messageId: makeAggregateSessionModelId({
                session: team,
                model: messageV1,
              }),
              body,
              attachments: selection.map(assetId => ({ assetId })),
            },
          });
          if (staged._tag === 'Failure') {
            setError(staged.failure.message);
            return;
          }
          setError('');
          setBody('');
          setSelection([]);
        }}
      >
        <fieldset>
          <legend>Attach files</legend>
          {assets?.map(asset => (
            <label key={asset.id}>
              <input
                type="checkbox"
                checked={selection.includes(asset.assetId)}
                onChange={e =>
                  setSelection(
                    e.target.checked
                      ? [...selection, asset.assetId]
                      : selection.filter(id => id !== asset.assetId),
                  )
                }
              />
              {asset.assetId}
            </label>
          ))}
        </fieldset>
        <label>
          Message{' '}
          <textarea
            required
            value={body}
            onChange={e => setBody(e.target.value)}
          />
        </label>
        <Button type="submit">Send</Button>
      </form>
      <output>{error}</output>
    </>
  );
}
