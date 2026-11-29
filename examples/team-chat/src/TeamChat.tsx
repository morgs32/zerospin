import { useEffect, useMemo, useState } from 'react';

import { Menu } from '@base-ui/react/menu';
import {
  ConnectedUserProvider,
  SessionProvider,
  SessionReady,
  useConnectedAggregateSession,
  useLiveQuery,
  useSession,
} from '@zerospin/react';
import { stageAggregateSessionCommand } from '@zerospin/sdk/browser';
import * as Effect from 'effect/Effect';
import localforage from 'localforage';

import { applicationLayer } from './applicationLayer';
import { teamSession } from './session';
// oxlint-disable-next-line import/default -- Vite generates the worker URL module.
import workerUrl from './team.worker?sharedworker&url';

const teams = ['red', 'green', 'blue'] as const;

export function TeamChat() {
  const [username, setUsername] = useState<string | null>();
  const [error, setError] = useState('');
  useEffect(() => {
    void localforage
      .getItem<string>('username')
      .then(setUsername)
      .catch(() => setError('Could not load your username.'));
  }, []);
  if (error) return <main role="alert">{error}</main>;
  if (username === undefined) return <main>Loading…</main>;
  if (!username) {
    return (
      <main>
        <h1>Team chat</h1>
        <form
          onSubmit={async event => {
            event.preventDefault();
            const name = String(
              new FormData(event.currentTarget).get('username') ?? '',
            ).trim();
            if (!name) return;
            try {
              await localforage.setItem('username', name);
              setUsername(name);
            } catch {
              setError('Could not save your username.');
            }
          }}
        >
          <label>
            Username <input name="username" required />
          </label>
          <button>Join chat</button>
        </form>
      </main>
    );
  }
  return <TeamPicker username={username} />;
}

function TeamPicker({ username }: { username: string }) {
  const [team, setTeam] = useState<(typeof teams)[number]>('red');
  useEffect(() => {
    document.cookie =
      'team-chat-name=' +
      encodeURIComponent(username) +
      '; Path=/; SameSite=Lax; Secure; Max-Age=31536000';
  }, [username]);
  const auth = useMemo(
    () => ({
      userId: username,
      getCredentials: () => Effect.succeed({ username }),
    }),
    [username],
  );
  return (
    <ConnectedUserProvider auth={auth}>
      <main>
        <header>
          <h1>{team} team</h1>
          <Menu.Root>
            <Menu.Trigger>Change teams</Menu.Trigger>
            <Menu.Portal>
              <Menu.Positioner>
                <Menu.Popup>
                  {teams.map(name => (
                    <Menu.Item key={name} onClick={() => setTeam(name)}>
                      {name}
                    </Menu.Item>
                  ))}
                </Menu.Popup>
              </Menu.Positioner>
            </Menu.Portal>
          </Menu.Root>
        </header>
        <TeamConversation key={team} team={team} />
      </main>
    </ConnectedUserProvider>
  );
}

function TeamConversation({ team }: { team: string }) {
  const [error, setError] = useState<Error>();
  const session = useConnectedAggregateSession(
    teamSession,
    { aggregateId: team, sharedWorkerUrl: workerUrl, layer: applicationLayer },
    { onFailure: setError },
  );
  if (error) return <p role="alert">{error.message}</p>;
  return (
    <SessionProvider session={session}>
      <SessionReady definition={teamSession} fallback={<p>Connecting…</p>}>
        <Conversation team={team} />
      </SessionReady>
    </SessionProvider>
  );
}

function Conversation({ team }: { team: string }) {
  const session = useSession(teamSession);
  const { data: messages } = useLiveQuery({
    session,
    query: db =>
      db.query.message.findMany({ orderBy: { createdAt: 'asc', id: 'asc' } }),
  });
  const [file, setFile] = useState<File>();
  const [posting, setPosting] = useState(false);
  const [text, setText] = useState('');
  const [error, setError] = useState('');
  return (
    <>
      <ol aria-label="Messages">
        {messages?.map(message => (
          <li key={message.id}>
            <strong>{message.author}</strong>
            <p>{message.text}</p>
            {message.attachmentAssetIds.map(assetId => {
              const src = session.url(
                '/messages/:messageId/attachments/:assetId',
                { messageId: message.id, assetId },
              );
              return (
                <div key={assetId}>
                  {message.attachmentContentType?.startsWith('image/') && (
                    <img
                      src={src}
                      alt="Message attachment"
                      style={{ maxWidth: '100%', maxHeight: '14rem' }}
                    />
                  )}
                  <a href={src}>Open attachment</a>
                  <button
                    type="button"
                    onClick={() => {
                      void navigator.clipboard
                        .writeText(new URL(src, window.location.href).href)
                        .catch(() => setError('Could not copy link.'));
                    }}
                  >
                    Copy link
                  </button>
                  {session.store.getState().initialized?.claims.userId ===
                    message.author && (
                    <button
                      type="button"
                      onClick={() => {
                        const result = stageAggregateSessionCommand({
                          session,
                          contractName: 'removeAttachment',
                          payload: { messageId: message.id, assetId },
                        });
                        if (result._tag === 'Failure') {
                          setError(result.failure.message);
                        }
                      }}
                    >
                      Remove attachment
                    </button>
                  )}
                </div>
              );
            })}
          </li>
        ))}
      </ol>
      <form
        onSubmit={async event => {
          event.preventDefault();
          if (posting) return;
          if (file) {
            const form = event.currentTarget;
            const data = new FormData(form);
            data.set('file', file);
            data.set('text', text);
            setPosting(true);
            try {
              const response = await fetch('/teams/' + team + '/attachments', {
                method: 'POST',
                body: data,
              });
              if (!response.ok) {
                throw new Error(
                  (await response.text()) || 'Attachment upload failed.',
                );
              }
              setText('');
              setFile(undefined);
              setError('');
              form.reset();
            } catch (error) {
              setError(
                error instanceof Error
                  ? error.message
                  : 'Attachment upload failed.',
              );
            } finally {
              setPosting(false);
            }
            return;
          }
          if (!text.trim()) return;
          const result = stageAggregateSessionCommand({
            session,
            contractName: 'sendMessage',
            payload: { text },
          });
          if (result._tag === 'Failure') {
            setError(result.failure.message);
            return;
          }
          setError('');
          setText('');
        }}
      >
        <input
          aria-label="Message"
          placeholder="Write a message"
          value={text}
          onChange={event => setText(event.target.value)}
        />
        <label>
          Attach file{' '}
          <input
            type="file"
            accept="image/png,image/jpeg,image/webp,text/plain"
            onChange={event => setFile(event.target.files?.[0])}
          />
        </label>
        {file && (
          <fieldset>
            <legend>Visible to</legend>
            <label>
              <input
                type="radio"
                name="visibility"
                value="team"
                defaultChecked
              />
              Everyone in this Team
            </label>
            <label>
              <input type="radio" name="visibility" value="only-me" />
              Only me
            </label>
          </fieldset>
        )}
        <button disabled={posting || (!file && !text.trim())}>
          {posting ? 'Posting…' : 'Send'}
        </button>
      </form>
      {error && <p role="alert">{error}</p>}
    </>
  );
}
