import type { IContractReadDb } from '@zerospin/core/contracts/make/makeContractReadDb';
import { makeCommandOperation } from '@zerospin/core/contracts/makeCommandOperation';
import type { IContractProgramInput } from '@zerospin/core/contracts/types';
import type { IInferCommandPayload } from '@zerospin/core/models/types';
import { makeZerospinError } from '@zerospin/error';
import { primitives } from '@zerospin/shapes';
import * as Effect from 'effect/Effect';

import { accountAggregate } from '../../declarations/aggregates/accountAggregate.ts';
import { receiveCommandV1 } from '../../declarations/contracts/receiveCommandV1.ts';
import { organizationV1 } from '../../declarations/models/organizationV1.ts';
import type { repositoryDb } from '../../declarations/models/repositoryDb.ts';
import { repositoryV1 } from '../../declarations/models/repositoryV1.ts';

export function checkEditor(input: {
  db: IContractReadDb<typeof repositoryDb.models>;
  identity: { userId: string };
}) {
  const { db } = input;
  if (
    'agentReservation' in db.models ||
    'command' in input ||
    input.identity.userId !== 'alice'
  ) {
    return Effect.fail(makeZerospinError('unexpected-guard-input'));
  }
  return Effect.void;
}

const payload = {
  action: primitives.enum({
    values: [
      'update',
      'create',
      'move',
      'roundTrip',
      'loseAccess',
      'regainAndEdit',
      'delete',
    ],
  }),
};
const move = {
  resourceId: 'rep_one',
  property: 'ownerId',
  prevId: 'org_source',
  nextId: 'org_destination',
} as const;
const operations = {
  changeAdmin: organizationV1.operations.update,
  create: repositoryV1.operations.create,
  move: repositoryV1.operations.move,
  remove: repositoryV1.operations.delete,
  update: repositoryV1.operations.update,
  notify: makeCommandOperation({
    destination: { aggregate: accountAggregate, version: 1 },
    contract: receiveCommandV1,
  }),
};
export const editRepository = {
  version: 1,
  payload,
  operations,
  program: Effect.fn('editRepository')(function* (
    props: IContractProgramInput<
      { payload: IInferCommandPayload<typeof payload> },
      typeof operations
    >,
  ) {
    const { payload, operations } = props;
    yield* operations.notify({ aggregateId: 'acc_one', payload: {} });
    const { action } = payload;
    if (action === 'create') {
      yield* operations.create({
        resourceId: 'rep_new',
        attributes: { ownerId: 'org_destination', name: 'hidden' },
      });
      return;
    }
    if (action === 'delete') {
      yield* operations.remove({ resourceId: 'rep_one' });
      return;
    }
    if (action === 'loseAccess' || action === 'regainAndEdit') {
      yield* operations.changeAdmin({
        resourceId: 'org_source',
        attributes: { admin: action === 'loseAccess' ? 'bob' : 'alice' },
      });
      if (action === 'loseAccess') return;
    }
    if (action === 'move' || action === 'roundTrip') {
      yield* operations.move(move);
      if (action === 'move') return;
      yield* operations.move({
        ...move,
        prevId: move.nextId,
        nextId: move.prevId,
      });
    }
    yield* operations.update({
      resourceId: 'rep_one',
      attributes: { name: 'edited' },
    });
  }),
} as const;
