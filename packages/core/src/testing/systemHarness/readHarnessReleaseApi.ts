import * as Effect from 'effect/Effect';
import * as Schema from 'effect/Schema';

import { makeContractReadDb } from '../../contracts/make/makeContractReadDb.ts';
import type { IReleaseApiMethod } from '../../declaration/releaseApi.ts';
import { resolveModels } from '../../models/selectionModels.ts';

import type { IHarnessOwnerStore } from './executionTypes.ts';

export const readHarnessReleaseApi = Effect.fn('systemHarness.readReleaseApi')(
  (props: {
    store: IHarnessOwnerStore;
    method: IReleaseApiMethod;
    input: unknown;
  }) => {
    return Effect.sync(() => {
      const { store, method, input } = props;
      const args = Schema.decodeUnknownSync(method.input)(input);
      return store.db.transaction(tx => {
        const reader = makeContractReadDb({
          db: tx,
          ...resolveModels(store.release),
        });
        return Effect.runSync(
          Effect.match(method.execute(reader, args), {
            onSuccess: success => ({ _tag: 'Success' as const, success }),
            onFailure: failure => ({ _tag: 'Failure' as const, failure }),
          }),
        );
      });
    });
  },
);
