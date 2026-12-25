import type { IAnyAggregateActorRelease } from '@zerospin/core/aggregateActor/types';
import type { IAnyServiceActorRelease } from '@zerospin/core/serviceActor/types';
import { makeZerospinError, mapParseError } from '@zerospin/error';
import * as Effect from 'effect/Effect';
import * as Schema from 'effect/Schema';
import * as SchemaTransformation from 'effect/SchemaTransformation';
import { isEqual, pick } from 'es-toolkit';

export const ProjectionValues = Schema.Record(Schema.String, Schema.String);

export type IProjectionActor = Pick<
  IAnyAggregateActorRelease | IAnyServiceActorRelease,
  'capturedSelections' | 'session' | 'authentication'
>;

/** Only exposed queries partition the view. The Aggregate address already binds aggregateId. */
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

// Worker names and durable subscriber cursors must agree even after an RPC reorders fields.
export const ProjectionKey = Schema.fromJsonString(ProjectionValues).pipe(
  Schema.decodeTo(
    ProjectionValues,
    SchemaTransformation.transform({
      decode: values => values,
      encode: values => pick(values, Object.keys(values).sort()),
    }),
  ),
);

type IProjectionProps = {
  actor: IProjectionActor;
  projection: typeof ProjectionValues.Type;
};

export const validateProjection = Effect.fn('validateProjection')(function* (
  props: IProjectionProps,
) {
  const { actor, projection } = props;
  if (
    !actor.session ||
    !isEqual(yield* bindProjection({ actor, identity: projection }), projection)
  ) {
    return yield* makeZerospinError('actor-capability-mismatch');
  }
});

export const encodeProjection = Effect.fn('encodeProjection')(function* (
  props: IProjectionProps,
) {
  const { projection } = props;
  yield* validateProjection(props);
  return yield* Schema.encodeEffect(ProjectionKey)(projection).pipe(
    mapParseError({
      code: 'repo-key-encode-failed',
      prefix: 'Invalid Actor projection',
    }),
  );
});

export const decodeProjection = (projectionKey: string) =>
  Schema.decodeUnknownEffect(ProjectionKey)(projectionKey).pipe(
    mapParseError({
      code: 'repo-key-decode-failed',
      prefix: 'Invalid stored Actor projection',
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
