import type { IAnyAggregateActorRelease } from '@zerospin/core/aggregateActor/types';
import type { IAnyServiceActorRelease } from '@zerospin/core/serviceActor/types';
import { makeZerospinError, mapParseError } from '@zerospin/error';
import { makeShapeCodecs } from '@zerospin/shapes';
import * as Effect from 'effect/Effect';
import * as Schema from 'effect/Schema';
import * as SchemaTransformation from 'effect/SchemaTransformation';
import { pick } from 'es-toolkit';

import { actorCommandIdentity } from '../actorCommandHistory/actorCommandIdentity.js';

export const ProjectionValues = Schema.Record(Schema.String, Schema.String);

export type IProjectionActor = Pick<
  IAnyAggregateActorRelease | IAnyServiceActorRelease,
  'capturedSelections' | 'session' | 'authentication'
>;

/** Only exposed queries need identity bindings. The Aggregate address already binds aggregateId. */
export const bindProjection = Effect.fn('bindProjection')(function* (props: {
  actor: IProjectionActor;
  identity: Readonly<Record<string, unknown>>;
}) {
  const { actor, identity } = props;
  const fields = new Set<string>();
  for (const model of Object.keys(actor.session?.exposedModels ?? {})) {
    const selection = actor.capturedSelections[model];
    if (!selection) {
      return yield* makeZerospinError('actor-capability-mismatch');
    }
    for (const binding of selection.query.bindings) {
      if (
        binding.type === 'identity' &&
        Object.hasOwn(actor.authentication?.identity ?? {}, binding.name)
      ) {
        fields.add(binding.name);
      }
    }
  }
  const projection: Record<string, string> = {};
  for (const field of [...fields].sort()) {
    const value = identity[field];
    if (typeof value !== 'string') {
      return yield* makeZerospinError('identity-result-invalid');
    }
    projection[field] = value;
  }
  return projection;
});

export const ProjectionKey = Schema.fromJsonString(ProjectionValues).pipe(
  Schema.decodeTo(
    ProjectionValues,
    SchemaTransformation.transform({
      decode: values => values,
      encode: values => pick(values, Object.keys(values).sort()),
    }),
  ),
);

/** The entire verified identity owns the subscriber. Bind selections separately in the release. */
export const validateActorIdentity = Effect.fn('validateActorIdentity')(
  function* ({
    actor,
    identity,
  }: {
    actor: IProjectionActor;
    identity: typeof actorCommandIdentity.Type;
  }) {
    if (
      !actor.session ||
      !actor.authentication ||
      Object.keys(actor.authentication.identity).length !==
        Object.keys(identity).length
    ) {
      return yield* makeZerospinError('actor-capability-mismatch');
    }
    yield* Schema.decodeUnknownEffect(
      makeShapeCodecs(actor.authentication.identity).portableCompleteCodec,
    )(identity, { onExcessProperty: 'error' }).pipe(
      mapParseError({
        code: 'actor-capability-mismatch',
        prefix: 'Invalid Actor identity',
      }),
    );
  },
);

export const encodeSubscriberIdentity = Effect.fn('encodeSubscriberIdentity')(
  function* (props: Parameters<typeof validateActorIdentity>[0]) {
    yield* validateActorIdentity(props);
    return yield* Schema.encodeEffect(actorCommandIdentity)(
      props.identity,
    ).pipe(
      mapParseError({
        code: 'repo-key-encode-failed',
        prefix: 'Invalid Actor identity',
      }),
    );
  },
);

export const decodeSubscriberIdentity = (identityKey: string) =>
  Schema.decodeUnknownEffect(actorCommandIdentity)(identityKey).pipe(
    mapParseError({
      code: 'repo-key-decode-failed',
      prefix: 'Invalid stored Actor identity',
    }),
  );

const Identity = Schema.Record(Schema.String, Schema.Unknown);

/** The view has already been validated against its release. Match the original verified values. */
export function matchesProjection(
  projection: typeof ProjectionValues.Type,
  identity: unknown,
) {
  return (
    Schema.is(Identity)(identity) &&
    Object.keys(projection).every(
      name =>
        Object.hasOwn(identity, name) && identity[name] === projection[name],
    )
  );
}
