import { makeZerospinError } from '@zerospin/error';
import { runSynchronousExit } from '@zerospin/shapes';
import * as Effect from 'effect/Effect';
import * as Exit from 'effect/Exit';

import {
  makeContractReadDb,
  type IContractReadDb,
} from '../contracts/make/makeContractReadDb.ts';
import { fenceTransaction } from '../drizzle/fenceTransaction.ts';
import type { IDb } from '../drizzle/types.ts';
import type { IAnyModels } from '../models/types.ts';
import { isSoleAsyncSuspension } from '../sessionExecution/isSoleAsyncSuspension.ts';

/** Fence synchronous contract reads to one evaluation on the committed model rows. */
export function makeStandaloneContractReads(props: {
  resources: Pick<IDb, 'query'>;
  models: IAnyModels;
}) {
  const { resources, models } = props;
  return Effect.fn('standalone.withContractReads')(function* <A, E, R>(
    program: (db: IContractReadDb) => Effect.Effect<A, E, R>,
  ) {
    const context = yield* Effect.context<R>();
    const reads = fenceTransaction(resources);
    let exit;
    try {
      exit = runSynchronousExit(
        Effect.scoped(program(makeContractReadDb({ db: reads.tx, models }))),
        Effect.runSyncExitWith(context),
        reads.close,
      );
    } finally {
      reads.close();
    }
    if (Exit.isFailure(exit) && isSoleAsyncSuspension(exit.cause)) {
      return yield* makeZerospinError({
        code: 'program-must-be-synchronous',
        message: 'Programs and their capabilities must complete synchronously',
      });
    }
    return yield* exit;
  });
}
