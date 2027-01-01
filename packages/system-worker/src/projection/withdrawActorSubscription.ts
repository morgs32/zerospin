import type { IDb } from '@zerospin/core/drizzle/types';
import { makeZerospinError, mapParseError } from '@zerospin/error';
import { and, eq } from 'drizzle-orm';
import type { AnySQLiteColumn, AnySQLiteTable } from 'drizzle-orm/sqlite-core';
import * as Effect from 'effect/Effect';
import * as Schema from 'effect/Schema';

import { ActorSubscriptionIdentity } from '../resourceBranch/ImportedActorEnrollment.js';

import {
  encodeSubscriberIdentity,
  type IProjectionActor,
} from './actorProjection.js';

type IActorSubscriberTable = AnySQLiteTable & {
  readonly actorName: AnySQLiteColumn<{ data: string }>;
  readonly identityKey: AnySQLiteColumn<{ data: string }>;
};

/** Remove the source cursor. The ActorVersionRepo owns its independent checkpoint. */
export const withdrawActorSubscription = Effect.fn(
  'VersionChain.withdrawActorSubscription',
)(function* <E, R>(props: {
  input: unknown;
  resolveActor(
    name: string,
  ): Effect.Effect<IProjectionActor & { version: number }, E, R>;
  activate(): Promise<void>;
  db(): IDb;
  table(): IActorSubscriberTable;
}) {
  const { actorName, actorVersion, identity } =
    yield* Schema.decodeUnknownEffect(ActorSubscriptionIdentity)(props.input, {
      onExcessProperty: 'error',
    }).pipe(
      mapParseError({
        code: 'actor-subscription-withdrawal-invalid',
        prefix: 'Invalid Actor subscription withdrawal',
      }),
    );
  const actor = yield* props.resolveActor(actorName);
  if (actor.version !== actorVersion) {
    return yield* makeZerospinError('actor-version-unsupported');
  }
  if (actor.ownerWide) {
    return yield* makeZerospinError('actor-capability-mismatch');
  }
  const identityKey = yield* encodeSubscriberIdentity({ actor, identity });
  yield* Effect.promise(props.activate);
  const table = props.table();
  props
    .db()
    .delete(table)
    .where(
      and(eq(table.actorName, actorName), eq(table.identityKey, identityKey)),
    )
    .run();
});
