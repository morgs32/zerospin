import { makeZerospinError } from '@zerospin/error';
import * as Effect from 'effect/Effect';
import * as Exit from 'effect/Exit';

import { makeAggregateNodeOptimisticView } from '../AggregateNode/makeAggregateNodeOptimisticView.ts';
import {
  makeContractReadDb,
  type IContractReadDb,
} from '../contracts/make/makeContractReadDb.ts';
import { isSoleAsyncSuspension } from '../sessionExecution/isSoleAsyncSuspension.ts';

/** The SharedWorker uses one projection for live predictions and synchronous committed reads. */
export async function makeStandaloneModelView(
  props: Parameters<typeof makeAggregateNodeOptimisticView>[0],
) {
  const { sessionDefinition } = props;
  const { rehearseCommitted, ...view } =
    await makeAggregateNodeOptimisticView(props);
  const withContractReads = Effect.fn('evaluateStandaloneModels')(function* <
    A,
    E,
    R,
  >(program: (db: IContractReadDb) => Effect.Effect<A, E, R>) {
    const exit = yield* Effect.exit(
      rehearseCommitted(tx =>
        program(
          makeContractReadDb({ db: tx, models: sessionDefinition.models }),
        ).pipe(Effect.scoped),
      ),
    );
    if (Exit.isSuccess(exit)) return exit.value;
    if (isSoleAsyncSuspension(exit.cause)) {
      return yield* makeZerospinError({
        code: 'program-must-be-synchronous',
        message: 'Programs and their capabilities must complete synchronously',
      });
    }
    return yield* Effect.failCause(exit.cause);
  });
  return { ...view, withContractReads };
}
