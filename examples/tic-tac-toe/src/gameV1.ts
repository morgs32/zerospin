import * as sdk from '@zerospin/sdk/browser';
import * as Schema from 'effect/Schema';

import { gameModel } from './gameModel';

const GameMarkSchema = Schema.Literals(['X', 'O']);

export const game = sdk.makeModel({
  definition: gameModel,
  version: 1,
  attributes: {
    board: sdk.primitives.text(),
    computerMoveFailure: sdk.primitives.text({ nullable: true }),
  },
  indexes: [],
});
export const gameClaimsSchema = Schema.Struct({ instanceId: Schema.String });
export const claimsSchema = Schema.Struct({
  ...sdk.aggregateActorClaimsSchema.fields,
  ...gameClaimsSchema.fields,
});
export const credentialsSchema = Schema.Struct({ token: Schema.String });

export function outcome(board: string): 'playing' | 'X' | 'O' | 'draw' {
  for (const [a, b, c] of [
    [0, 1, 2],
    [3, 4, 5],
    [6, 7, 8],
    [0, 3, 6],
    [1, 4, 7],
    [2, 5, 8],
    [0, 4, 8],
    [2, 4, 6],
  ]) {
    const mark = board[a!];
    if (
      Schema.is(GameMarkSchema)(mark) &&
      mark === board[b!] &&
      mark === board[c!]
    ) {
      return mark;
    }
  }
  return board.includes('.') ? 'playing' : 'draw';
}

export function turn(board: string): 'X' | 'O' | null {
  if (outcome(board) !== 'playing') {
    return null;
  }
  const marks = [...board];
  const xCount = marks.filter(mark => mark === 'X').length;
  const oCount = marks.filter(mark => mark === 'O').length;
  if (xCount === oCount) {
    return 'X';
  }
  return xCount === oCount + 1 ? 'O' : null;
}
