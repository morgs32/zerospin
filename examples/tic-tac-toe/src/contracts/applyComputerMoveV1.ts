import * as sdk from '@zerospin/sdk';
import { makeContinuation } from '@zerospin/sdk/server';
import * as Effect from 'effect/Effect';

import { game, turn } from '../gameV1';
import { isValidMove } from '../isValidMove';

import { playExternalOMoveDefinitionV1 } from './playExternalOMoveDefinitionV1';

export const applyComputerMoveV1 = makeContinuation({
  definition: sdk.defineAggregateContract('applyComputerMove'),
  version: 1,
  continues: playExternalOMoveDefinitionV1,
  models: {
    game: {
      model: game,
      fields: ['createdAt', 'updatedAt', 'board', 'computerMoveFailure'],
    },
  },
  failures: {
    invalidMove: sdk.ContractError.schema({ code: 'invalid-move' }),
  },
  operations: { updateGame: game.operations.update },
  program: Effect.fn('applyComputerMove.program')(function* (props) {
    const { payload, outcome, db, operations, failures } = props;
    const current = yield* db.findFirst(game, {
      where: { id: { eq: payload.id } },
    });
    if (
      current === undefined ||
      current.board !== payload.board ||
      turn(current.board) !== 'O' ||
      (outcome._tag === 'Success' &&
        !isValidMove(
          current.board,
          { board: payload.board, square: outcome.success },
          'O',
        ))
    ) {
      return yield* failures.invalidMove.make({ extra: null });
    }
    if (outcome._tag === 'Failure') {
      return yield* operations.updateGame({
        resourceId: payload.id,
        attributes: {
          computerMoveFailure: outcome.failure.message,
        },
      });
    }
    const square = outcome.success;
    const board =
      payload.board.slice(0, square) + 'O' + payload.board.slice(square + 1);
    yield* operations.updateGame({
      resourceId: payload.id,
      attributes: {
        board,
        computerMoveFailure: null,
      },
    });
  }),
});
