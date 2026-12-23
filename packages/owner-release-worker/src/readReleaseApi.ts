import { makeContractReadDb } from '@zerospin/core/contracts/make/makeContractReadDb';
import type { IReleaseApi } from '@zerospin/core/declaration/releaseApi';
import type { IDb } from '@zerospin/core/drizzle/types';
import type { IAnyModels } from '@zerospin/core/models/types';
import { mapParseError } from '@zerospin/error';
import type { makePinnedReads } from '@zerospin/system-worker/SystemRepo/releaseUse/makePinnedReads';
import * as Effect from 'effect/Effect';
import * as Schema from 'effect/Schema';

interface IReleaseApiProps {
  pinnedReads: ReturnType<typeof makePinnedReads>;
  catchup?: Effect.Effect<void, unknown> | undefined;
  release: { api: IReleaseApi; models: IAnyModels };
  db: Pick<IDb, 'query'>;
  storage: Pick<DurableObjectStorage, 'transactionSync'>;
}

/** Run one declared method against this materialization within its pinned read. */
export async function readReleaseApi(
  { release, pinnedReads, catchup, db, storage }: IReleaseApiProps,
  name: string,
  input: unknown,
) {
  if (!Object.hasOwn(release.api, name)) {
    throw new Error('Undeclared release read');
  }
  const method = release.api[name]!;
  const args = Effect.runSync(
    Schema.decodeUnknownEffect(method.input)(input).pipe(
      mapParseError({
        code: 'release-api-input-invalid',
        prefix: 'Invalid release API input',
      }),
    ),
  );
  const { result } = await pinnedReads.run(name, async () => {
    if (catchup) await Effect.runPromise(catchup);
    return storage.transactionSync(() => {
      const reader = makeContractReadDb({ db, models: release.models });
      const result = Effect.runSync(
        Effect.match(method.execute(reader, args), {
          onSuccess: success => ({ _tag: 'Success' as const, success }),
          onFailure: failure => ({ _tag: 'Failure' as const, failure }),
        }),
      );
      return { result };
    });
  });
  return { result };
}
