import { useState } from 'react';

import { Button } from '@base-ui/react/button';
import {
  ClerkProvider,
  SignIn,
  useSession as useClerk,
  UserButton,
} from '@clerk/react';
import { createFileRoute } from '@tanstack/react-router';
import { makeZerospinError } from '@zerospin/error';
import { uploadFile } from '@zerospin/media-library/browser';
import {
  ConnectedUserProvider,
  makeAggregateSessionModelId,
  SessionProvider,
  SessionReady,
  stageAggregateSessionCommand,
  useConnectedAggregateSession,
  useConnectedUser,
  useLiveQuery,
  useSession,
} from '@zerospin/react';
import { PublishableKey, ZerospinApiUrl } from '@zerospin/sdk/browser';
import * as Effect from 'effect/Effect';
import * as Layer from 'effect/Layer';
import * as Redacted from 'effect/Redacted';

import { routes } from '../routes.ts';
// oxlint-disable-next-line import/default -- Vite emits a URL for this SharedWorker.
import libraryWorker from '../zerospin/library.worker?sharedworker&url';
import { librarySession } from '../zerospin/librarySession.ts';
import { assetV1 } from '../zerospin/models/assetV1.ts';
import { messageV1 } from '../zerospin/models/messageV1.ts';
// oxlint-disable-next-line import/default -- Vite emits a URL for this SharedWorker.
import teamWorker from '../zerospin/team.worker?sharedworker&url';
import { teamSession } from '../zerospin/teamSession.ts';

export const Route = createFileRoute('/')({ ssr: false, component: App });
const layer = Layer.mergeAll(
  Layer.succeed(
    ZerospinApiUrl,
    import.meta.env.VITE_ZEROSPIN_SYSTEM_URL ??
      'https://api.team-chatroom.zerospin.localhost',
  ),
  Layer.succeed(
    PublishableKey,
    Redacted.make(import.meta.env.VITE_ZEROSPIN_PUBLISHABLE_KEY ?? 'pk_dev'),
  ),
);
function App() {
  const key = import.meta.env.VITE_CLERK_PUBLISHABLE_KEY;
  if (!key) return <output>Set VITE_CLERK_PUBLISHABLE_KEY to sign in.</output>;
  if (!navigator.onLine) {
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
  const { session, isLoaded } = useClerk();
  if (!isLoaded) return <output>Loading sign-in…</output>;
  if (!session) return <SignIn routing="hash" />;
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
    <ConnectedUserProvider auth={{ userId: session.user.id, getCredentials }}>
      <UserButton />
      <TeamChooser />
    </ConnectedUserProvider>
  );
}
function TeamChooser() {
  const user = useConnectedUser();
  const [teamId, setTeamId] = useState(() =>
    new URLSearchParams(location.search).get('team') === 'blue'
      ? 'blue'
      : 'red',
  );
  return user ? (
    <main>
      <h1>Team Chatroom</h1>
      <label>
        Team{' '}
        <select value={teamId} onChange={e => setTeamId(e.target.value)}>
          <option value="red">Red</option>
          <option value="blue">Blue</option>
        </select>
      </label>
      <Sessions key={teamId} teamId={teamId} userId={user.userId} />
    </main>
  ) : (
    <output>Sign in online to open Team Chatroom.</output>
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
    <SessionProvider session={library}>
      <SessionProvider session={team}>
        <output>{error}</output>
        <SessionReady
          definition={librarySession}
          fallback={<p>Opening your files…</p>}
        >
          <SessionReady
            definition={teamSession}
            fallback={<p>Opening Team messages…</p>}
          >
            <Chat teamId={teamId} />
          </SessionReady>
        </SessionReady>
      </SessionProvider>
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
      <ul>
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
