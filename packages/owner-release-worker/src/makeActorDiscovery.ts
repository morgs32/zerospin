import type { IAnyAggregateActorRelease } from '@zerospin/core/aggregateActor/types';
import type { IDb } from '@zerospin/core/drizzle/types';
import { canonicalSessionIdentity } from '@zerospin/core/identity/sameSessionIdentity';
import type { IAnyModels } from '@zerospin/core/models/types';
import type { IAnyServiceActorRelease } from '@zerospin/core/serviceActor/types';
import { makeZerospinError, mapParseError } from '@zerospin/error';
import { makeShapeCodecs } from '@zerospin/shapes';
import type { IRecoveryRegistry } from '@zerospin/system-worker/makeRecoveryRegistry/makeRecoveryRegistry';
import * as Effect from 'effect/Effect';
import * as Schema from 'effect/Schema';
import { pick } from 'es-toolkit';

type IActor = IAnyAggregateActorRelease | IAnyServiceActorRelease;
type IActorIdentity = {
  actorName: string;
  actorVersion: number;
  identity: Schema.JsonObject;
};
const discoveredPrefix = 'actor-discovery/discovered/';
const pendingPrefix = 'actor-discovery/pending/';

/** Keep first discoveries in the same transaction as the owner position that produced them. */
export function makeActorDiscovery<R>(props: {
  db: IDb;
  storage: Pick<DurableObjectStorage, 'kv'>;
  recovery: IRecoveryRegistry<R>;
  release(): { actors: Readonly<Record<string, IActor>>; models: IAnyModels };
  head(): number;
  ensure(actor: IActorIdentity): Effect.Effect<void, unknown, R>;
}) {
  const { kv } = props.storage;

  const capture = Effect.fn('ActorDiscovery.capture')(function* (
    tx: Pick<IDb, '_'>,
    through: number,
    operations?: readonly { operationName: string }[],
  ) {
    const { actors, models } = props.release();
    for (const actor of Object.values(actors)) {
      const { capturedIdentities: query, authentication } = actor;
      if (!query || !authentication) continue;
      const dependencies = new Set([
        query.model.modelName,
        ...query.joinedModels,
      ]);
      if (
        operations &&
        !operations.some(
          op => 'modelName' in op && dependencies.has(String(op.modelName)),
        )
      ) {
        continue;
      }
      if ([...dependencies].some(name => models[name] !== query.models[name])) {
        return yield* makeZerospinError('actor-capability-mismatch');
      }
      const fields = Object.keys(authentication.identity);
      const { rowCodec, portableCompleteCodec } = makeShapeCodecs(
        authentication.identity,
      );
      for (const row of query.all(tx, {})) {
        const identity = yield* Schema.decodeUnknownEffect(rowCodec)(
          pick(row, fields),
        ).pipe(
          Effect.flatMap(Schema.encodeEffect(portableCompleteCodec)),
          mapParseError({
            code: 'identity-result-invalid',
            prefix: 'Invalid discovered Actor identity',
          }),
        );
        if (!Schema.is(Schema.JsonObject)(identity)) {
          return yield* makeZerospinError('identity-result-invalid');
        }
        const marker =
          actor.name +
          '/' +
          actor.version +
          '/' +
          canonicalSessionIdentity(identity);
        if (kv.get(discoveredPrefix + marker)) continue;
        kv.put(discoveredPrefix + marker, true);
        kv.put(
          pendingPrefix + String(through).padStart(16, '0') + '/' + marker,
          {
            actorName: actor.name,
            actorVersion: actor.version,
            identity,
          } satisfies IActorIdentity,
        );
      }
    }
  });

  props.recovery.register(
    'ensureDiscoveredActors',
    Effect.gen(function* () {
      for (const [marker, actor] of kv.list<IActorIdentity>({
        prefix: pendingPrefix,
        limit: 100,
      })) {
        yield* props.ensure(actor);
        kv.delete(marker);
      }
    }),
    () =>
      !kv.list({ prefix: pendingPrefix, limit: 1 })[Symbol.iterator]().next()
        .done,
  );

  return {
    capture,
    captureInitial: Effect.suspend(() => {
      if (
        !Object.values(props.release().actors).some(
          actor => actor.capturedIdentities,
        )
      ) {
        return Effect.void;
      }
      return props.recovery.commitWithRecovery(
        Effect.sync(() => {
          const through = props.head();
          props.db.transaction(tx => Effect.runSync(capture(tx, through)));
        }),
      );
    }),
  };
}
