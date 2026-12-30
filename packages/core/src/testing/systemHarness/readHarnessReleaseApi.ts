import * as Effect from 'effect/Effect';
import * as Exit from 'effect/Exit';
import * as Schema from 'effect/Schema';

import { makeContractReadDb } from '../../contracts/make/makeContractReadDb.ts';
import type { IReleaseApiMethod } from '../../declaration/releaseApi.ts';
import { resolveModels } from '../../models/selectionModels.ts';

import type { IHarnessOwnerStore } from './executionTypes.ts';

export const readHarnessReleaseApi = Effect.fn('systemHarness.readReleaseApi')(
  function* (props: {
    store: IHarnessOwnerStore;
    method: IReleaseApiMethod;
    input: unknown;
  }) {
    const { store, method, input } = props;
    const args = Schema.decodeUnknownSync(method.input)(input);
    const exit = store.db.transaction(tx => {
      const reader = makeContractReadDb({
        db: tx,
        ...resolveModels(store.release),
      });
      return Effect.runSyncExit(method.execute(reader, args));
    });
    if (Exit.isFailure(exit)) return yield* Effect.failCause(exit.cause);
    return exit.value;
  },
);
