import { makeZerospinError, mapParseError } from '@zerospin/error';
import * as Effect from 'effect/Effect';
import * as Schema from 'effect/Schema';
import { isEqual } from 'es-toolkit';
import type { Connection } from 'partyserver';

import { reportActorInitialization } from '../projection/reportActorInitialization.js';

type IWaitingActor = {
  phase: 'initializing' | 'awaiting-resume';
  setupDeadline?: number;
  ownerVersion: number;
  actorVersion: number;
};

export const notifyActorEnrollment = Effect.fn(
  'ActorChain.notifyActorEnrollment',
)(function* <SOURCE, KEY>(props: {
  key: KEY;
  sourceKey: SOURCE;
  sourceSchema: Schema.Schema<SOURCE>;
  split: (source: SOURCE) => {
    key: KEY;
    ownerVersion: number;
    actorVersion: number;
  };
  status: { status: 'ready' } | { status: 'failed'; code: string };
  activate: () => Promise<void>;
  connections: () => Iterable<Connection<IWaitingActor>>;
}) {
  const { key, sourceKey, sourceSchema, split, status, activate, connections } =
    props;
  const source = yield* Schema.decodeUnknownEffect(Schema.toType(sourceSchema))(
    sourceKey,
    { onExcessProperty: 'error' },
  ).pipe(
    mapParseError({
      code: 'projection-history-source-mismatch',
      prefix: 'Invalid Actor enrollment source',
    }),
  );
  if (
    status.status === 'failed' &&
    !Schema.is(Schema.NonEmptyString)(status.code)
  ) {
    return yield* makeZerospinError('actor-initialization-status-invalid');
  }
  const binding = split(source);
  if (!isEqual(binding.key, key)) {
    return yield* makeZerospinError('projection-history-source-mismatch');
  }
  yield* Effect.promise(activate);
  for (const connection of connections()) {
    const state = connection.state;
    if (
      state?.phase !== 'initializing' ||
      state.setupDeadline !== undefined ||
      state.ownerVersion !== binding.ownerVersion ||
      state.actorVersion !== binding.actorVersion
    ) {
      continue;
    }
    reportActorInitialization(connection, status, current =>
      connection.setState({ ...current, phase: 'awaiting-resume' }),
    );
  }
});
