import { makeZerospinError, mapParseError } from '@zerospin/error';
import * as Effect from 'effect/Effect';
import * as Schema from 'effect/Schema';
import type * as SchemaAST from 'effect/SchemaAST';
import { mapValues } from 'es-toolkit';

import type { IContractRelease } from '../contracts/types.ts';
import { VersionSchema } from '../declaration/VersionSchema.ts';
import { directActorFacts } from '../identity/actorClaimsSchema.ts';
import type { IClaimsSchema } from '../identity/types.ts';
import { validateIdentityPayload } from '../identity/validateIdentityPayload.ts';

import type { IAnyActorRelease } from './types.ts';
import { guardFacts, Unrecorded, UnrecordedFact } from './Unrecorded.ts';

type IActor = IAnyActorRelease<'aggregate'> | IAnyActorRelease<'service'>;
const Facts = Schema.Struct({
  identity: Schema.Record(Schema.String, Schema.Unknown),
  claims: Schema.Record(Schema.String, Schema.Unknown),
});

export const ActorAdapter = Schema.declare(
  (value: unknown): value is (facts: typeof Facts.Type) => unknown =>
    typeof value === 'function',
);
export const actorUpgrades = new WeakMap<
  object,
  {
    previous: IActor;
    up: typeof ActorAdapter.Type | undefined;
    down: typeof ActorAdapter.Type | undefined;
  }
>();

function* recordFilters(
  checks: readonly SchemaAST.Check<unknown>[],
): Generator<SchemaAST.Filter<unknown>> {
  for (const check of checks) {
    if (check._tag === 'Filter') yield check;
    else yield* recordFilters(check.checks);
  }
}

function historicalFields(schema: IClaimsSchema, values: unknown) {
  if (
    !Schema.is(Facts.fields.identity)(values) ||
    !Object.values(values).includes(Unrecorded)
  ) {
    return Schema.toType(schema);
  }
  const historical = schema.mapFields(fields =>
    mapValues(fields, (field, name) =>
      values[name] === Unrecorded
        ? Schema.UniqueSymbol(Unrecorded)
        : Schema.toType(field),
    ),
  );
  const checks = schema.ast.checks;
  if (!checks) return historical;
  // A record check that reads an unavailable field cannot validate it.
  // Independent checks still have to reject malformed recorded values.
  return historical.check(
    Schema.makeFilter((input, _ast, options) => {
      const recorded = guardFacts(input);
      for (const filter of recordFilters(checks)) {
        try {
          const issue = filter.run(recorded, schema.ast, options);
          if (issue) return issue;
        } catch (error) {
          if (!(error instanceof UnrecordedFact)) throw error;
        }
      }
      return undefined;
    }),
  );
}

function adaptedFactsSchema(
  authentication: NonNullable<IActor['authentication']>,
  output: unknown,
) {
  const schema = directActorFacts(authentication);
  const facts = Schema.is(Facts)(output) ? output : undefined;
  return Schema.Struct({
    identity: historicalFields(schema.fields.identity, facts?.identity),
    claims: historicalFields(schema.fields.claims, facts?.claims),
  });
}

const adaptActorFacts = Effect.fn('adaptActorFacts')(function* (props: {
  newest: IActor;
  toVersion: number;
  fromVersion: number;
  original: Readonly<Record<string, unknown>>;
}) {
  const { newest, fromVersion, toVersion, original } = props;
  const upward = fromVersion < toVersion;
  const steps = [];
  let current = newest;
  while (current.version !== Math.min(fromVersion, toVersion)) {
    const edge = actorUpgrades.get(current);
    if (!edge) return yield* makeZerospinError('actor-facts-adapter-missing');
    steps.push(
      upward
        ? { destination: current, adapter: edge.up }
        : { destination: edge.previous, adapter: edge.down },
    );
    current = edge.previous;
  }
  let facts = yield* Schema.decodeUnknownEffect(Facts)(original).pipe(
    mapParseError({
      code: 'actor-facts-invalid',
      prefix: 'Invalid verified Actor facts',
    }),
  );
  if (upward) steps.reverse();
  for (const { destination, adapter } of steps) {
    if (!destination.authentication) {
      return yield* makeZerospinError('actor-facts-invalid');
    }
    const adapted = adapter
      ? yield* Effect.try({
          try: () => adapter(facts),
          catch: () => makeZerospinError('actor-facts-adapter-failed'),
        })
      : facts;
    facts = yield* Schema.decodeUnknownEffect(
      adaptedFactsSchema(destination.authentication, adapted),
    )(adapted, { onExcessProperty: 'error' }).pipe(
      mapParseError({
        code: adapter
          ? 'actor-facts-adapter-output-invalid'
          : 'actor-facts-adapter-missing',
        prefix: 'Invalid adapted Actor facts',
      }),
    );
  }
  return facts;
});

// Symbols cannot cross the source Worker boundary. A recorded null is
// boxed like any other value and remains distinct from an unrecorded field.
const PreparedFields = Schema.Record(
  Schema.String,
  Schema.NullOr(Schema.Struct({ value: Schema.Unknown })),
);
export const DownFactsSchema = Schema.Struct({
  actorVersion: VersionSchema,
  identity: PreparedFields,
  claims: PreparedFields,
});

/** A pinned older release has no access to the newer Actor's down adapters. */
export const prepareDownFacts = Effect.fn('prepareDownFacts')(
  function* (props: {
    actor: IActor | undefined;
    original: Readonly<Record<string, unknown>> | undefined;
    receivingActorVersion: number | null;
  }) {
    const { actor, original, receivingActorVersion } = props;
    if (
      !actor ||
      !original ||
      receivingActorVersion === null ||
      receivingActorVersion >= actor.version
    ) {
      return null;
    }
    const facts = yield* adaptActorFacts({
      newest: actor,
      fromVersion: actor.version,
      toVersion: receivingActorVersion,
      original,
    });
    const prepare = (value: unknown) =>
      value === Unrecorded ? null : { value };
    return {
      actorVersion: receivingActorVersion,
      identity: mapValues(facts.identity, prepare),
      claims: mapValues(facts.claims, prepare),
    };
  },
);

/** Adapt policy inputs independently of the payload. Never repair a mismatched protected field. */
export const receivingActorFacts = Effect.fn('receivingActorFacts')(
  function* (props: {
    actor: IActor | undefined;
    source?: IActor | undefined;
    fromVersion: number;
    original: Readonly<Record<string, unknown>> | undefined;
    downFacts?: typeof DownFactsSchema.Type | null;
    contract: IContractRelease;
    payload: unknown;
  }) {
    const {
      actor,
      source,
      fromVersion,
      original,
      downFacts,
      contract,
      payload,
    } = props;
    if (!actor?.authentication || !original) return original;
    let facts = original;
    if (fromVersion > actor.version && !source) {
      if (downFacts?.actorVersion !== actor.version) {
        return yield* makeZerospinError('actor-facts-adapter-missing');
      }
      const restore = (field: (typeof PreparedFields.Type)[string]) =>
        field === null ? Unrecorded : field.value;
      const adapted = {
        identity: mapValues(downFacts.identity, restore),
        claims: mapValues(downFacts.claims, restore),
      };
      facts = yield* Schema.decodeUnknownEffect(
        adaptedFactsSchema(actor.authentication, adapted),
      )(adapted, { onExcessProperty: 'error' }).pipe(
        mapParseError({
          code: 'actor-facts-adapter-output-invalid',
          prefix: 'Invalid prepared Actor facts',
        }),
      );
    } else if (fromVersion !== actor.version) {
      facts = yield* adaptActorFacts({
        newest: source && fromVersion > actor.version ? source : actor,
        fromVersion,
        toVersion: actor.version,
        original,
      });
    }
    yield* validateIdentityPayload({
      actor,
      contract,
      claims: facts,
      payload,
      requireBindings: false,
    });
    return facts;
  },
);
