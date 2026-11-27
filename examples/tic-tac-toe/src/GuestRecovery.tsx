import { useState } from 'react';

import { requestGuest } from './requestGuest';

export function GuestRecovery() {
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState(false);
  async function startNewGuest() {
    setBusy(true);
    try {
      await navigator.locks.request('tic-tac-toe-guest', async () => {
        const guest = await requestGuest(null, true);
        localStorage.setItem('tic-tac-toe-guest', guest.userId);
      });
      window.location.reload();
    } catch {
      setFailure(true);
      setBusy(false);
    }
  }
  return (
    <main>
      <p role="alert">
        {failure
          ? 'Could not create a new guest.'
          : 'Could not open this game.'}
      </p>
      <button onClick={() => window.location.reload()}>Retry connection</button>
      <p>
        A new guest starts with an empty board. Your existing games stay with
        the current guest.
      </p>
      <button disabled={busy} onClick={startNewGuest}>
        Start as a new guest
      </button>
    </main>
  );
}
