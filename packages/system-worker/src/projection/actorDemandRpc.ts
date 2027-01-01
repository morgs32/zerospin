import { makeZerospinError, mapParseError } from '@zerospin/error';
import * as Effect from 'effect/Effect';
import * as Schema from 'effect/Schema';

import type { actorCommandIdentity } from '../actorCommandHistory/actorCommandIdentity.js';

import {
  validateActorIdentity,
  type IProjectionActor,
} from './actorProjection.js';

type IContext = {
  actor(): IProjectionActor | undefined;
  identity: typeof actorCommandIdentity.Type;
  activate(): Promise<void>;
};

const MembershipDemandInput = Schema.Tuple([
  Schema.Boolean,
  Schema.Number.check(
    Schema.isInt(),
    Schema.isBetween({ minimum: 0, maximum: Number.MAX_SAFE_INTEGER }),
  ),
]);

const SessionDemandInput = Schema.Tuple([
  Schema.NonEmptyString.check(Schema.isMaxLength(256)),
  Schema.Boolean,
]);

/** The owner release hands off a committed membership transition. */
export const setActorMembershipDemand = Effect.fn(
  'ActorVersionRepo.setMembershipDemand',
)(function* <E, R>(
  props: IContext & {
    input: unknown;
    set(wanted: boolean, through: number): Effect.Effect<void, E, R>;
  },
) {
  const [wanted, through] = yield* Schema.decodeUnknownEffect(
    MembershipDemandInput,
  )(props.input, { onExcessProperty: 'error' }).pipe(
    mapParseError({
      code: 'actor-membership-demand-invalid',
      prefix: 'Invalid Actor membership demand',
    }),
  );
  const actor = props.actor();
  if (!actor?.membership) {
    return yield* makeZerospinError('actor-capability-mismatch');
  }
  yield* validateActorIdentity({ actor, identity: props.identity });
  yield* Effect.promise(props.activate);
  yield* props.set(wanted, through);
});

/** The Session transport owns a connection's demand after admission and at close. */
export const setActorSessionDemand = Effect.fn(
  'ActorVersionRepo.setSessionDemand',
)(function* <E, R>(
  props: IContext & {
    input: unknown;
    set(connectionId: string, wanted: boolean): Effect.Effect<void, E, R>;
  },
) {
  const [connectionId, wanted] = yield* Schema.decodeUnknownEffect(
    SessionDemandInput,
  )(props.input, { onExcessProperty: 'error' }).pipe(
    mapParseError({
      code: 'actor-session-demand-invalid',
      prefix: 'Invalid Actor Session demand',
    }),
  );
  const actor = props.actor();
  if (!actor?.session) {
    return yield* makeZerospinError('actor-capability-mismatch');
  }
  yield* validateActorIdentity({ actor, identity: props.identity });
  yield* Effect.promise(props.activate);
  yield* props.set(connectionId, wanted);
});
