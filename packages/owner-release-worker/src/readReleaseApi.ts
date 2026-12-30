import { makeContractReadDb } from '@zerospin/core/contracts/make/makeContractReadDb';
import type { IReleaseApi } from '@zerospin/core/declaration/releaseApi';
import type { IDb } from '@zerospin/core/drizzle/types';
import {
  resolveModels,
  type IModelDeclarations,
} from '@zerospin/core/models/selectionModels';
import { mapParseError } from '@zerospin/error';
import type { makePinnedReads } from '@zerospin/system-worker/SystemRepo/releaseUse/makePinnedReads';
import * as Effect from 'effect/Effect';
import * as Schema from 'effect/Schema';

/** Only a declared, decoded read may start the Repo or pin the release. */
export async function readReleaseApi(props: {
  name: string;
  input: unknown;
  activate: () => Promise<void>;
  pinnedReads: ReturnType<typeof makePinnedReads>;
  catchup?: Effect.Effect<void, unknown> | undefined;
  release: IModelDeclarations & { api: IReleaseApi };
  db: Pick<IDb, 'query'>;
  storage: Pick<DurableObjectStorage, 'transactionSync'>;
}) {
  const { name, input, activate, release, pinnedReads, catchup, db, storage } =
    props;
  if (typeof name !== 'string' || !Object.hasOwn(release.api, name)) {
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
  await activate();
  const { result } = await pinnedReads.run(name, async () => {
    if (catchup) await Effect.runPromise(catchup);
    return storage.transactionSync(() => {
      const reader = makeContractReadDb({ db, ...resolveModels(release) });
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
