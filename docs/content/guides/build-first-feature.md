---
title: Build your first feature
description: Follow Tic Tac Toe's model, contracts, actor, release, System, session, and React UI from source.
order: 3
---

## Work in the runnable Tic Tac Toe example

Complete [the quickstart](/guides/quickstart) first. Open `examples/tic-tac-toe`; this guide walks its real source rather than asking you to assemble an untested sample application. The first release lets a player create a game and play X. Later releases add saved positions. A backend-only continuation plays O.

The defining files are deliberately separate. Each model/contract version has its own file, and the session definition is a named export. Import those definitions directly instead of adding a `models.ts` or `contracts.ts` declaration barrel.

## 1. Define the local row

`src/gameV1.ts` gives the row a stable model identity and attributes:

```ts title="src/gameModel.ts"
import * as sdk from '@zerospin/sdk';

export const gameModel = sdk.defineModel({ name: 'game', abbreviation: 'gam' });
```

```ts title="src/gameV1.ts — model declaration"
import * as sdk from '@zerospin/sdk';

import { gameModel } from './gameModel';

export const game = sdk.makeModel({
  definition: gameModel,
  version: 1,
  attributes: {
    board: sdk.primitives.text(),
    computerMoveFailure: sdk.primitives.text({ nullable: true }),
  },
  indexes: [],
});
```

The `gam_` resource ID identifies the row. The aggregate ID identifies the owner instance; they are different identities. The game address and resource ID refer to one board. Starting a new game retains the guest user ID. See [Models and IDs](/handbook/models-and-ids).

The board is nine characters: `.` means empty. `outcome()` in the same source file checks the eight winning lines and determines `playing`, a winner, or `draw`.

## 2. Create a typed command

This is the complete `src/contracts/createGameV1.ts` declaration:

```ts title="src/contracts/createGameV1.ts"
import * as sdk from '@zerospin/sdk';
import * as Effect from 'effect/Effect';

import { gameModel } from '../gameModel';
import { game } from '../gameV1';

export const createGame = sdk.makeContract({
  definition: sdk.defineAggregateContract('createGame'),
  version: 1,
  models: { game: { model: game, fields: [] } },
  failures: {
    invalidMove: sdk.ContractError.schema({ code: 'invalid-move' }),
  },
  payload: { id: sdk.modelId({ model: gameModel }) },
  guard: Effect.fn('createGame.guard')(function* ({ failures, db }) {
    if ((yield* db.findFirst(game)) !== undefined) {
      return yield* failures.invalidMove.make({ extra: null });
    }
  }),
  operations: { createGame: game.operations.create },
  program: ({ payload, operations }) =>
    operations.createGame({
      resourceId: payload.id,
      attributes: {
        board: '.........',
        computerMoveFailure: null,
      },
    }),
});
```

An **Effect** describes a computation. `Effect.fn` names it for diagnostics, and `yield*` runs an Effect inside its generator. The guard reads the invocation database and refuses an invalid command through a declared failure. Its empty field list grants an ID-only read, which is enough to check whether a game exists. It does not perform a network request.

The named map `operations: { createGame: game.operations.create }` declares exact create permission. Calling the injected `operations.createGame` method returns an **Effect** that validates, snapshots and records the deferred mutation. The program returns only its domain result, which is void here. Checked evaluation returns `{ operations, result }` and applies nothing. The surrounding workflow encodes the result and applies the complete batch in its transaction; an omitted result codec retains null.

## 3. Make stale writes explicit

`src/contracts/playXV1.ts` accepts `{ id, board, square }`. The submitted board is the caller's observed state. Its guard reads the current row and calls `isValidMove` to require the same board, X's turn, a playing game, a square from 0 through 8, and an empty square.

After the guard succeeds, its complete mutation program is:

```ts title="src/contracts/playXV1.ts — named operations and program"
operations: {
  updateGame: game.operations.update,
  playO: playExternalOMoveDefinitionV1.externalOperation,
},
program: Effect.fn('playX.program')(function* ({ payload, operations }) {
  const board =
    payload.board.slice(0, payload.square) +
    'X' +
    payload.board.slice(payload.square + 1);
  yield* operations.updateGame({
    resourceId: payload.id,
    attributes: { board },
  });
  if (outcome(board) === 'playing') {
    yield* operations.playO({ payload: { id: payload.id, board } });
  }
  return null;
}),
```

Use the [full contract](https://github.com/morgs32/zerospin/blob/main/examples/tic-tac-toe/src/contracts/playXV1.ts) and [shared move rule](https://github.com/morgs32/zerospin/blob/main/examples/tic-tac-toe/src/isValidMove.ts) from the checked-out example. A second tab's stale move fails rather than silently overwriting a newer board. Browser staging and authoritative execution both enforce the rule.

## 4. Give the actor an identity and selected view

The browser and the `human` Actor import `playerIdentity` from `src/playerIdentity.ts`. The backend verifies the guest token and returns `{ identity: { userId }, claims: { instanceId }, expiresAt }`. It converts the verified JWT `exp` from seconds to milliseconds. At that deadline the Session needs fresh credentials to submit new commands or sync protected data. The Aggregate address is `<guest UUID>.<game UUID>`. The Actor’s `authorize` checks the guest against the address on both direct and Session calls.

The Actor’s `createGame` and `playX` guards compare `payload.id` with `claims.instanceId`. The `savePosition` guard checks `payload.gameId`. These checks stay on the backend. The shared program reads the game row selected from the Aggregate address.

```ts title="src/humanActorV1.ts — selected game"
selections: {
  game: db.findMany(game, {
    where: { RAW: (row, { eq }) => eq(row.id, aggregateGameId) },
  }),
},
```

Here `db`, `aggregateGameId`, and the registered contracts are the named definitions in the [complete actor file](https://github.com/morgs32/zerospin/blob/main/examples/tic-tac-toe/src/humanActorV1.ts). The Actor exposes `createGame` and `playX`. For identity-provider integration, follow [Authentication](/guides/authenticate).

## 5. Register the owner and System

`src/gameAggregateReleaseV1.ts` registers the model, actor, ordinary creation and X commands, and the external O implementation under `game@1`. Its authoritative `human.playX` guard rechecks the game and move against owner state before execution.

The System registers the authored Aggregate release.

```ts title="src/system.ts"
import { makeSystem } from '@zerospin/core/system/make/makeSystem/makeSystem';

import { aggregateRelease } from './gameAggregateReleaseV1';
import { gameReleaseV2 } from './gameAggregateReleaseV2';
import { gameReleaseV3 } from './gameAggregateReleaseV3';

export const system = makeSystem({
  name: 'tic-tac-toe',
  aggregates: {
    game: {
      releases: { 1: aggregateRelease, 2: gameReleaseV2, 3: gameReleaseV3 },
    },
  },
});
```

`zerospin.config.ts` supplies this System, its `systemId`, and the deterministic computer-move provider layer. A **Layer** supplies runtime dependencies; replacing that provider changes how O is chosen without changing public X commands. See [Releases and systems](/handbook/releases-and-systems).

## 6. Bind the browser to the same public declarations

[`gameSessionDefinition.ts`](https://github.com/morgs32/zerospin/blob/main/examples/tic-tac-toe/src/gameSessionDefinition.ts) binds `game@3` and `human@3` to `playerIdentity`. It selects `game` and `savedPosition@2` and grants the tab `createGame`, `playX` and `savePosition@2`. The tab shares the pure external operation definition with `playX`. The provider and the O continuation stay on the backend.

The pure definition is imported directly by the managed React hook, its readers
and the application worker. Host options and the application layer remain separate.
`useConnectedAggregateSession` starts its browser resources after commit and owns
replacement and release. Connection opens the module SharedWorker from
`sharedWorkerUrl` using the known declaration/backend scope and requested aggregate
ID. The SharedWorker authenticates the attachment and selects its identity-specific
Node/database; the page does not fetch a discovery snapshot.
[React and Next.js](/guides/react-and-nextjs) explains browser bundling and client boundaries.

## 7. Read and write inside the React owner

The mounted owner supplies host inputs to the hook, then publishes its handle:

```tsx title="src/app.tsx — owner"
import {
  SessionProvider,
  SessionReady,
  useConnectedAggregateSession,
} from '@zerospin/react';
import { Effect } from 'effect';
import workerUrl from './game.node.worker?sharedworker&url';
import { applicationLayer } from './applicationLayer';
import { gameSessionDefinition } from './gameSessionDefinition';

// Mount under ConnectedUserProvider after selecting the guest.
function GameOwner({ aggregateId }: { aggregateId: string }) {
  const session = useConnectedAggregateSession(gameSessionDefinition, {
    sharedWorkerUrl: workerUrl,
    layer: applicationLayer,
    aggregateId,
  });
  return (
    <SessionProvider session={session}>
      <h1>Tic-Tac-Toe</h1>
      <SessionReady
        definition={gameSessionDefinition}
        fallback={<p>Connecting…</p>}
      >
        <Board />
      </SessionReady>
    </SessionProvider>
  );
}
```

These values and the application-local `Board` component are established in the [full application](https://github.com/morgs32/zerospin/blob/main/examples/tic-tac-toe/src/app.tsx). Inside `Board`, read the session from the provider, query the local row, and submit a move:

```tsx title="src/app.tsx — inside Board"
import { useLiveQuery, useSession } from '@zerospin/react';

const gameSession = useSession(gameSessionDefinition);
const { data: current } = useLiveQuery({
  session: gameSession,
  key: id,
  query: (db, gameId) => db.findFirst(db.models.game, { where: { id: { eq: gameId } } }),
});

// In the square's click handler, after checking that current is present:
const result = sdk.stageAggregateSessionCommand({
  session: gameSession,
  contractName: 'playX',
  payload: { id, board: current.board, square },
});
setError(result._tag === 'Failure' ? result.failure.message : null);
```

`SessionReady` prevents database readers from mounting before readiness and withdraws them if readiness is lost; the heading remains mounted. `useSession(gameSessionDefinition)` reads only the matching ready session. `useLiveQuery` observes committed local changes. Staging returns synchronously: Success means the optimistic tab transaction committed, not that O has played or the backend finalized X. The session then hands that occurrence to the Node and server; later failures reconcile the view.

## 8. Add the retained backend opponent

The ordinary `playX` program records its game update and an O request together,
using `playExternalOMoveDefinitionV1.externalOperation`. The pure definition owns
payload/response codecs and imports no provider. Completed games record no O work.
Browser staging validates the full batch and applies only the X update. Original
canonical execution freezes the request under the originating aggregate instance
and release with the source changes and `outcome`.

Backend `playExternalOMove` consumes that exact pure definition and requests
a square from `ChooseComputerMove`. Its `continuation` registers
`applyComputerMoveV1` on the Game release. That program checks the frozen board
against the current game, then applies a valid O move or records a request
failure. The `human` Actor grants `playX`. The provider and continuation
implementations stay on the backend.

Read [the ordinary X move](https://github.com/morgs32/zerospin/blob/main/examples/tic-tac-toe/src/contracts/playXV1.ts),
[the pure O definition](https://github.com/morgs32/zerospin/blob/main/examples/tic-tac-toe/src/contracts/playExternalOMoveDefinitionV1.ts),
[the external O request](https://github.com/morgs32/zerospin/blob/main/examples/tic-tac-toe/src/contracts/playExternalOMoveV1.ts),
and [the continuation](https://github.com/morgs32/zerospin/blob/main/examples/tic-tac-toe/src/contracts/applyComputerMoveV1.ts),
then follow [Server and external work](/guides/server-and-external-work).

## Check the result

Run `pnpm nx run tic-tac-toe:ts` and `pnpm nx run tic-tac-toe:build`. The visible outcome is a reactive board with immediate X prediction and a later authoritative O move. Two stale competing moves cannot both overwrite the same board. Completed games have no new O work. A changed identity remounts the owner, while an interrupted connection resumes the retained game.

Do not resubmit an uncertain command as a new action merely because a response is late. Read the [command lifecycle guide](/guides/write-commands) before building retry buttons. Fixed-schema edits in this prerelease require empty development storage.
