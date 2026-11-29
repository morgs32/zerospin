import { useEffect, useMemo, useState } from 'react';

import { Menu } from '@base-ui/react/menu';
import {
  ConnectedUserProvider,
  SessionProvider,
  SessionReady,
  useConnectedAggregateSession,
  useSession,
  useLiveQuery,
} from '@zerospin/react';
import { stageAggregateSessionCommand } from '@zerospin/sdk/browser';
import * as Effect from 'effect/Effect';
import localforage from 'localforage';

import { applicationLayer } from './applicationLayer';
import { teamSession } from './session';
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
  if (!username)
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
            Username <input name="username" required autoFocus />
          </label>
          <button>Join chat</button>
        </form>
      </main>
    );
  return <TeamPicker username={username} />;
}

function TeamPicker({ username }: { username: string }) {
  const [team, setTeam] = useState<(typeof teams)[number]>('red');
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
        <Conversation />
      </SessionReady>
    </SessionProvider>
  );
}

function Conversation() {
  const session = useSession(teamSession);
  const { data: messages } = useLiveQuery({
    session,
    query: db =>
      db.query.message.findMany({ orderBy: { createdAt: 'asc', id: 'asc' } }),
  });
  const [text, setText] = useState('');
  const [error, setError] = useState('');
  return (
    <>
      <ol aria-label="Messages">
        {messages?.map(message => (
          <li key={message.id}>
            <strong>{message.author}</strong>
            <p>{message.text}</p>
          </li>
        ))}
      </ol>
      <form
        onSubmit={event => {
          event.preventDefault();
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
        <button disabled={!text.trim()}>Send</button>
      </form>
      {error && <p role="alert">{error}</p>}
    </>
  );
}
