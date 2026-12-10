import { useEffect, useState, useSyncExternalStore } from 'react';

import { makeZerospinError } from '@zerospin/error';
import {
  ConnectedUserProvider,
  SessionProvider,
  SessionReady,
  useConnectedAggregateSession,
  useConnectedUser,
  useLiveQuery,
  useSession,
} from '@zerospin/react';
import * as sdk from '@zerospin/sdk/browser';
import * as Effect from 'effect/Effect';
import { decodeJwt } from 'jose';

import { applicationLayer } from './applicationLayer';
import workerUrl from './game.node.worker?sharedworker&url';
import { gameSessionDefinition } from './gameSessionDefinition';
import { game, outcome, turn } from './gameV1';
import { GuestRecovery } from './GuestRecovery';
import { GuestCredentialUnavailable, requestGuest } from './requestGuest';
import { savedPositionV2 } from './savedPositionV2';

const observeConnection = (notify: () => void) => {
  window.addEventListener('offline', notify);
  window.addEventListener('online', notify);
  return () => {
    window.removeEventListener('offline', notify);
    window.removeEventListener('online', notify);
  };
};
export function App() {
  const online = useSyncExternalStore(
    observeConnection,
    () => navigator.onLine,
    () => undefined,
  );
  if (online === undefined) return <p>Connecting…</p>;
  if (!online) {
    return (
      <ConnectedUserProvider>
        <SelectedGame />
      </ConnectedUserProvider>
    );
  }
  return <OnlineGame />;
}

function gameGuestAuth(userId: string, initialToken?: string) {
  const expiresAt = initialToken
    ? (decodeJwt(initialToken).exp ?? 0) * 1000
    : 0;
  return {
    userId,
    getCredentials: () =>
      Effect.tryPromise({
        try: async () => {
          const token = Date.now() < expiresAt ? initialToken : undefined;
          initialToken = undefined;
          return { token: token ?? (await requestGuest(userId)).token };
        },
        catch: error =>
          makeZerospinError(
            error instanceof GuestCredentialUnavailable
              ? 'game-guest-credential-missing'
              : 'game-guest-unavailable',
          ),
      }),
  };
}

function OnlineGame() {
  const [auth, setAuth] = useState(() => {
    const userId = localStorage.getItem('tic-tac-toe-guest');
    return userId ? gameGuestAuth(userId) : undefined;
  });
  const [error, setError] = useState(false);
  useEffect(() => {
    function selectSavedGuest(event: StorageEvent) {
      if (event.key !== 'tic-tac-toe-guest') return;
      const userId = localStorage.getItem('tic-tac-toe-guest');
      setError(false);
      setAuth(userId ? gameGuestAuth(userId) : undefined);
    }
    window.addEventListener('storage', selectSavedGuest);
    return () => window.removeEventListener('storage', selectSavedGuest);
  }, []);
  useEffect(() => {
    if (auth) return;
    let mounted = true;
    void navigator.locks
      .request('tic-tac-toe-guest', async () => {
        if (!mounted) return;
        const existing = localStorage.getItem('tic-tac-toe-guest');
        if (existing) {
          setAuth(gameGuestAuth(existing));
          return;
        }
        const guest = await requestGuest(null);
        localStorage.setItem('tic-tac-toe-guest', guest.userId);
        if (mounted) setAuth(gameGuestAuth(guest.userId, guest.token));
      })
      .catch(() => {
        if (mounted) setError(true);
      });
    return () => {
      mounted = false;
    };
  }, [auth]);
  if (error) return <GuestRecovery />;
  if (!auth) return <p>Connecting…</p>;
  return (
    <ConnectedUserProvider auth={auth}>
      <SelectedGame />
    </ConnectedUserProvider>
  );
}

function SelectedGame() {
  const guest = useConnectedUser();
  if (!guest) return <p>Connect online to start a game.</p>;
  return <GameSession key={guest.userId} userId={guest.userId} />;
}

function GameSession({ userId }: { userId: string }) {
  const [gameId] = useState(() => {
    const key = 'tic-tac-toe-game:' + userId;
    const value = localStorage.getItem(key) ?? crypto.randomUUID();
    localStorage.setItem(key, value);
    return value;
  });
  const [failure, setFailure] = useState<Error>();
  const session = useConnectedAggregateSession(
    gameSessionDefinition,
    {
      sharedWorkerUrl: workerUrl,
      layer: applicationLayer,
      aggregateId: userId + '.' + gameId,
    },
    { onFailure: setFailure },
  );
  if (
    failure &&
    'code' in failure &&
    failure.code === 'game-guest-credential-missing'
  ) {
    return <GuestRecovery />;
  }
  return (
    <SessionProvider session={session}>
      <main>
        <p className="eyebrow">ZEROSPIN · BACKEND OPPONENT</p>
        <h1>Tic-Tac-Toe</h1>
        <p>You play X. Your opponent plays O, even with this tab closed.</p>
        {failure && <p role="alert">{failure.message}</p>}
        <SessionReady
          definition={gameSessionDefinition}
          fallback={<p>Connecting…</p>}
        >
          <Board id={sdk.prefixId(game, gameId)} userId={userId} />
        </SessionReady>
      </main>
    </SessionProvider>
  );
}

function Board({ id, userId }: { id: `gam_${string}`; userId: string }) {
  const gameSession = useSession(gameSessionDefinition);
  const { data: current } = useLiveQuery({
    session: gameSession,
    key: id,
    query: (db, gameId) =>
      db.findFirst(game, { where: { id: { eq: gameId } } }),
  });
  const { data: savedPositions } = useLiveQuery({
    session: gameSession,
    key: id,
    query: (db, gameId) =>
      db.findMany(savedPositionV2, {
        where: { gameId: { eq: gameId } },
        orderBy: { createdAt: 'desc', id: 'asc' },
      }),
  });
  const [error, setError] = useState<string | null>(null);
  if (current === undefined) {
    return (
      <button
        onClick={() => {
          const result = sdk.stageAggregateSessionCommand({
            session: gameSession,
            contractName: 'createGame',
            payload: { id },
          });
          if (result._tag === 'Failure') setError(result.failure.message);
        }}
      >
        Start game{error ? ` — ${error}` : ''}
      </button>
    );
  }
  const gameOutcome = outcome(current.board);
  const gameTurn = turn(current.board);
  return (
    <>
      <h2 aria-live="polite">
        {current.computerMoveFailure !== null
          ? 'O could not choose a move. Start a new game.'
          : gameOutcome === 'playing'
            ? gameTurn === 'X'
              ? 'Your turn'
              : 'O is thinking…'
            : gameOutcome === 'draw'
              ? 'A draw!'
              : `${gameOutcome} wins!`}
      </h2>
      <div className="board" aria-label="Tic-Tac-Toe board">
        {[...current.board].map((mark, square) => (
          <button
            key={square}
            aria-label={`Square ${square + 1}: ${mark === '.' ? 'empty' : mark}`}
            disabled={mark !== '.' || gameTurn !== 'X'}
            onClick={() => {
              const result = sdk.stageAggregateSessionCommand({
                session: gameSession,
                contractName: 'playX',
                payload: { id, board: current.board, square },
              });
              setError(
                result._tag === 'Failure' ? result.failure.message : null,
              );
            }}
          >
            {mark === '.' ? '' : mark}
          </button>
        ))}
      </div>
      {current.computerMoveFailure !== null ? (
        <p role="alert">{current.computerMoveFailure}</p>
      ) : null}
      {error ? <p role="alert">{error}</p> : null}
      <div className="game-actions">
        <button
          onClick={() => {
            const result = sdk.stageAggregateSessionCommand({
              session: gameSession,
              contractName: 'savePosition',
              payload: {
                gameId: current.id,
                positionId: sdk.prefixId(savedPositionV2, crypto.randomUUID()),
              },
            });
            setError(result._tag === 'Failure' ? result.failure.message : null);
          }}
        >
          Save position
        </button>
        <button
          onClick={() => {
            localStorage.removeItem('tic-tac-toe-game:' + userId);
            window.location.reload();
          }}
        >
          New game
        </button>
      </div>
      <section
        className="saved-positions"
        aria-labelledby="saved-positions-title"
      >
        <h2 id="saved-positions-title">Saved positions</h2>
        {savedPositions === undefined ? (
          <p>Loading saved positions…</p>
        ) : savedPositions.length === 0 ? (
          <p>No saved positions yet.</p>
        ) : (
          <div className="saved-positions-list">
            {savedPositions.map(position => (
              <article className="saved-position" key={position.id}>
                <div
                  className="board saved-board"
                  role="img"
                  aria-label={`Saved board: ${[...position.content.board]
                    .map(mark => (mark === '.' ? 'empty' : mark))
                    .join(', ')}`}
                >
                  {[...position.content.board].map((mark, square) => (
                    <span key={square} aria-hidden="true">
                      {mark === '.' ? '' : mark}
                    </span>
                  ))}
                </div>
                <p>
                  {position.content.turn === null
                    ? 'Finished'
                    : `${position.content.turn} to move`}
                </p>
              </article>
            ))}
          </div>
        )}
      </section>
    </>
  );
}
