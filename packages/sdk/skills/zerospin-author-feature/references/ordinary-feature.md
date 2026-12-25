# Ordinary create command

This reduced Tic Tac Toe example uses the public SDK/browser entrypoint. Reuse
the application's canonical model. Check `identity.userId` against the guest in `aggregateId` during `authorize`
and compare `payload.id` to `claims.instanceId` in its `createGame` guard.
Keep the shared contract portable.

```ts title="src/gameModel.ts"
import * as sdk from '@zerospin/sdk';

export const gameModel = sdk.defineModel({ name: 'game', abbreviation: 'gam' });
```

```ts title="src/gameV1.ts"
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

```ts title="src/contracts/createGameV1.ts"
import * as sdk from '@zerospin/sdk';
import { Effect } from 'effect';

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
      attributes: { board: '.........', computerMoveFailure: null },
    }),
});
```

The payload ID is a `gam_` resource ID. The shared guard refuses repeated
creation within the selected rows. Its read scope is `models`. Its
mutation permission is the named `operations.createGame` method. That method
returns a recording Effect, and the omitted result codec means void completion.

Turn and game result derive from the board; they are not stored attributes.
`computerMoveFailure` independently retains the current computer request's
failure message. The shared Model has five SQL fields (id, createdAt, updatedAt,
board and computerMoveFailure); complete resources retain bound modelName/version
through the existing Model codecs. The ordinary guard reads the Actor-selected
instance, so it does not impose one Game resource per Aggregate.

A handled computer-request Failure preserves that board and records its message;
it does not retry automatically. A successful O continuation updates the board
and clears the message. Both application hosts show the retained Failure and
offer New game with a separate Game identity.

## Register the same declaration

- Add the canonical `game` model and `createGame` contract to the intended actor's
  database, selected view and explicit capability as applicable. Its authenticated
  identity must determine the selected game row.
- Add those same definitions and that actor to the existing aggregate release.
  Preserve other registrations. The ordinary guard is evaluated authoritatively;
  put caller-specific checks in the Actor guard.
- Add that same `createGame` object to the existing browser session's public
  contracts. The actor, owner and browser all use one ordinary declaration and
  program, including when it records command or pure external operations.
- Register the release under its exact name/version in `makeSystem`. Import
  `defineAggregate` from `@zerospin/sdk`. Import `makeAggregate`, `makeSystem`,
  and `makeConfig` from `@zerospin/sdk/server` in backend files. Retain the application's stable `systemId`.

Use existing application type/build checks for declaration and browser-import
coherence. Behavioral success is one creation; a repeated or unauthorized
creation must refuse without applying a mutation. Compilation alone does not
prove that behavior.

See the Handbook on [contracts and operations](https://github.com/morgs32/zerospin/blob/main/docs/content/handbook/contracts-and-operations.md).
