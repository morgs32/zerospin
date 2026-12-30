import type { IContractReadDb } from '@zerospin/core/contracts/make/makeContractReadDb';
import type { IProjectedReadModels } from '@zerospin/core/contracts/readProjection';
import type { IContractProgramInput } from '@zerospin/core/contracts/types';
import type { IInferCommandPayload } from '@zerospin/core/models/types';
import { makeZerospinError } from '@zerospin/error';
import { primitives } from '@zerospin/shapes';
import * as Effect from 'effect/Effect';
import * as Schema from 'effect/Schema';

import { organizationV1 } from '../../declarations/models/organizationV1.ts';
import type { repositoryDb } from '../../declarations/models/repositoryDb.ts';
import { repositoryV1 } from '../../declarations/models/repositoryV1.ts';

import { editRepository } from './editRepository.ts';

export const transferOwnership = {
  version: 1,
  payload: { destination: primitives.id({ abbreviation: 'org' }) },
} as const;
type ITransferOwnership = IInferCommandPayload<
  typeof transferOwnership.payload
>;
const transferPayload = {
  ...transferOwnership.payload,
  name: primitives.text(),
  fail: primitives.boolean(),
};
type ITransfer = IInferCommandPayload<typeof transferPayload>;
export const checkTransfer = Effect.fn('checkTransfer')(function* (props: {
  db: IContractReadDb<typeof repositoryDb.models>;
  payload: ITransferOwnership;
  identity: { userId: string };
}) {
  const { db, payload, identity } = props;
  const source = yield* db.findFirst(repositoryV1, {
    where: { id: 'rep_one' },
    with: { owner: true },
  });
  const destination = yield* db.findFirst(organizationV1, {
    where: { id: payload.destination },
  });
  if (source?.owner?.admin !== identity.userId || !destination?.accepts) {
    return yield* makeZerospinError('transfer-forbidden');
  }
});
const reads = {
  repository: { model: repositoryV1, fields: ['name'] },
} as const;
const shared = {
  update: repositoryV1.operations.update,
  notify: editRepository.operations.notify,
};
export const transferRepository = {
  version: 1,
  payload: transferPayload,
  models: reads,
  result: Schema.Array(Schema.String),
  operations: shared,
  program: Effect.fn('transferRepository')(function* (
    props: IContractProgramInput<
      {
        db: IContractReadDb<IProjectedReadModels<typeof reads>>;
        payload: ITransfer;
      },
      typeof shared
    >,
  ) {
    const { db, payload, operations } = props;
    const row = yield* db.findFirst(repositoryV1, { where: { id: 'rep_one' } });
    if (!row) return yield* makeZerospinError('repository-missing');

    yield* operations.update({
      resourceId: row.id,
      attributes: { name: payload.name },
    });
    yield* operations.notify({ aggregateId: 'acc_one', payload: {} });
    return Object.keys(row).sort();
  }),
} as const;
const canonical = {
  repository: { model: repositoryV1, fields: ['ownerId', 'name'] },
} as const;
const extensionOperations = { move: repositoryV1.operations.move };
const readOwnershipMove = Effect.fn('readOwnershipMove')(function* (
  db: IContractReadDb<IProjectedReadModels<typeof canonical>>,
  destination: ITransferOwnership['destination'],
) {
  const row = yield* db.findFirst(repositoryV1, { where: { id: 'rep_one' } });
  if (!row) return;
  const move = {
    resourceId: row.id,
    property: 'ownerId',
    prevId: row.ownerId,
    nextId: destination,
  } as const;
  return { row, move };
});
export const changeOwner = {
  models: canonical,
  operations: extensionOperations,
  program: Effect.fn('changeOwner')(function* ({
    db,
    payload,
    operations,
  }: IContractProgramInput<
    {
      db: IContractReadDb<IProjectedReadModels<typeof canonical>>;
      payload: ITransferOwnership;
    },
    typeof extensionOperations
  >) {
    const transfer = yield* readOwnershipMove(db, payload.destination);
    if (!transfer) return yield* makeZerospinError('repository-missing');
    yield* operations.move(transfer.move);
  }),
};
export const changeOwnerAfterRename = {
  models: canonical,
  operations: extensionOperations,
  program: Effect.fn('changeOwnerAfterRename')(function* (
    props: IContractProgramInput<
      {
        db: IContractReadDb<IProjectedReadModels<typeof canonical>>;
        payload: ITransfer;
      },
      typeof extensionOperations
    >,
  ) {
    const { db, payload, operations } = props;
    const transfer = yield* readOwnershipMove(db, payload.destination);
    if (transfer?.row.name !== 'edited') {
      return yield* makeZerospinError('repository-not-ready');
    }
    const { move } = transfer;
    yield* operations.move(move);
    // The second move must fail its precondition after the first one applied.
    if (payload.fail) yield* operations.move(move);
  }),
};
