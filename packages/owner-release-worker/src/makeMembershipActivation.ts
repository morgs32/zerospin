import type { IAnyAggregateActorRelease } from '@zerospin/core/aggregateActor/types';
import { makeContractReadDb } from '@zerospin/core/contracts/make/makeContractReadDb';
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
type IMember = {
  actorName: string;
  actorVersion: number;
  identity: Schema.JsonObject;
};
type ITransition = { member: IMember; wanted: boolean; through: number };
const memberPrefix = 'actor-membership/member/';
const transitionPrefix = 'actor-membership/pending/';

/** Capture each committed membership change and hand it off in owner order. */
export function makeMembershipActivation<R>(props: {
  db: IDb;
  storage: Pick<DurableObjectStorage, 'kv' | 'sync'>;
  recovery: IRecoveryRegistry<R>;
  release(): { actors: Readonly<Record<string, IActor>>; models: IAnyModels };
  head(): number;
  setDemand(transition: ITransition): Effect.Effect<void, unknown, R>;
}) {
  const { kv } = props.storage;
  const pending = () =>
    !kv.list({ prefix: transitionPrefix, limit: 1 })[Symbol.iterator]().next()
      .done;

  // The owner records transitions in the same SQLite transaction as the
  // model changes. Keeping each transition covers grant then withdraw while
  // the Actor Repo is unavailable, even if the final membership is unchanged.
  const capture = Effect.fn('MembershipActivation.capture')(function* (
    tx: Pick<IDb, 'query'>,
    through: number,
    operations?: readonly { operationName: string }[],
  ) {
    const { models, actors } = props.release();
    const read = makeContractReadDb({ db: tx, models });
    for (const actor of Object.values(actors)) {
      const { membership, authentication } = actor;
      if (
        !membership ||
        !authentication ||
        (operations &&
          !operations.some(
            op => 'modelName' in op && op.modelName === membership,
          ))
      ) {
        continue;
      }
      const model = models[membership];
      if (!model) return yield* makeZerospinError('actor-capability-mismatch');
      const fields = Object.keys(authentication.identity);
      const codec = makeShapeCodecs(
        authentication.identity,
      ).portableCompleteCodec;
      const actorPrefix = memberPrefix + actor.name + '/';
      const previous = new Map(kv.list<IMember>({ prefix: actorPrefix }));
      const present = new Map<string, IMember>();
      for (const row of yield* read.findMany(model)) {
        const identity = yield* Schema.encodeEffect(codec)(
          pick(row, fields),
        ).pipe(
          mapParseError({
            code: 'identity-result-invalid',
            prefix: 'Invalid membership identity',
          }),
        );
        if (!Schema.is(Schema.JsonObject)(identity)) {
          return yield* makeZerospinError('identity-result-invalid');
        }
        const member = {
          actorName: actor.name,
          actorVersion: actor.version,
          identity,
        };
        present.set(actorPrefix + canonicalSessionIdentity(identity), member);
      }
      const indexPrefix =
        transitionPrefix + String(through).padStart(16, '0') + '/';
      for (const [marker, member] of present) {
        if (previous.has(marker)) continue;
        kv.put(indexPrefix + marker, {
          member,
          through,
          wanted: true,
        } satisfies ITransition);
        kv.put(marker, member);
      }
      for (const [marker, member] of previous) {
        if (present.has(marker)) continue;
        kv.put(indexPrefix + marker, {
          member,
          through,
          wanted: false,
        } satisfies ITransition);
        kv.delete(marker);
      }
    }
  });

  props.recovery.register(
    'reconcileActorMemberships',
    Effect.gen(function* () {
      const transitions = Array.from(
        kv.list<ITransition>({
          prefix: transitionPrefix,
          limit: 100,
        }),
      );
      for (const [marker, transition] of transitions) {
        yield* props.setDemand(transition);
        kv.delete(marker);
      }
    }),
    pending,
  );

  return {
    capture,
    // A resource branch installs inherited membership without evaluating commands.
    arm: Effect.suspend(() => {
      if (
        !Object.values(props.release().actors).some(actor => actor.membership)
      ) {
        return Effect.void;
      }
      return props.recovery.commitWithRecovery(
        Effect.sync(() => {
          const through = props.head();
          props.db.transaction(tx => Effect.runSync(capture(tx, through)));
        }).pipe(Effect.asVoid),
      );
    }),
  };
}
