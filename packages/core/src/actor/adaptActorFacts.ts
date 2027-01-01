import { makeZerospinError, mapParseError } from '@zerospin/error';
import * as Effect from 'effect/Effect';
import * as Schema from 'effect/Schema';
import type * as SchemaAST from 'effect/SchemaAST';
import { cloneDeep, isPlainObject } from 'es-toolkit';

import { AdapterRefused } from '../contracts/AdapterRefused.ts';
import { VersionSchema } from '../declaration/VersionSchema.ts';
import { directActorFacts } from '../identity/actorClaimsSchema.ts';

import type { IAnyActorRelease } from './types.ts';
import { guardFacts, Unrecorded, UnrecordedFact } from './Unrecorded.ts';

type IActor = IAnyActorRelease<'aggregate'> | IAnyActorRelease<'service'>;
type IFactRecord = Readonly<Record<string, unknown>>;
type IFactSchema = Schema.Struct<
  Readonly<Record<string, Schema.Codec<unknown, unknown>>>
>;

// Fact names are authored schema keys. Define own properties even when a key
// is also present on Object.prototype.
function mapFactValues<V, U>(
  record: Readonly<Record<string, V>>,
  map: (value: V, name: string) => U,
) {
  return Object.fromEntries(
    Object.entries(record).map(([name, value]) => [name, map(value, name)]),
  );
}

const ActorAdapter = Schema.declare(
  (value: unknown): value is (record: IFactRecord) => unknown =>
    typeof value === 'function',
);
export const ActorAdapters = Schema.Struct({
  identity: Schema.optionalKey(ActorAdapter),
  access: Schema.optionalKey(ActorAdapter),
});
export const actorUpgrades = new WeakMap<
  object,
  {
    previous: IActor;
    up: typeof ActorAdapters.Type | undefined;
    down: typeof ActorAdapters.Type | undefined;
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

function historicalFields(schema: IFactSchema, values: IFactRecord) {
  if (!Object.values(values).includes(Unrecorded)) {
    return Schema.toType(schema);
  }
  const historical = schema.mapFields(fields =>
    mapFactValues(fields, (field, name) =>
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

const EmptyAccess = Schema.Struct({});
function factSchemas(actor: IActor) {
  if (!actor.authentication) return;
  const { identity } = directActorFacts(actor.authentication).fields;
  return { identity, access: actor.accessSchema ?? EmptyAccess };
}

type IFactName = 'identity' | 'access';
type IFactError =
  | 'actor-facts-invalid'
  | 'actor-facts-adapter-missing'
  | 'actor-facts-adapter-output-invalid';

const decodeFactRecord = Effect.fn('decodeActorFactRecord')(function* (props: {
  fields: IFactSchema;
  input: unknown;
  code: IFactError;
  record: IFactName;
  project?: boolean;
}) {
  const { fields, input, code, record, project = false } = props;
  const prefix = `Invalid Actor ${record} facts`;
  if (
    !isPlainObject(input) ||
    Effect.isEffect(input) ||
    typeof input.then === 'function'
  ) {
    return yield* makeZerospinError({ code, message: prefix });
  }
  const keys = Object.keys(fields.fields);
  const values = project
    ? Object.fromEntries(
        keys
          .filter(key => Object.hasOwn(input, key))
          .map(key => [key, input[key]]),
      )
    : input;
  const historical = code !== 'actor-facts-invalid';
  if (
    (!keys.length && Object.keys(values).length !== 0) ||
    (!historical && Object.values(values).includes(Unrecorded))
  ) {
    return yield* makeZerospinError({ code, message: prefix });
  }
  const schema = historical
    ? historicalFields(fields, values)
    : Schema.toType(fields);
  const decoded = yield* Schema.decodeUnknownEffect(schema)(values, {
    onExcessProperty: project ? 'ignore' : 'error',
  }).pipe(mapParseError({ code, prefix }));
  if (
    record === 'access' &&
    Object.values(project ? decoded : values).some(
      value =>
        !(historical && value === Unrecorded) && !Schema.is(Schema.Json)(value),
    )
  ) {
    return yield* makeZerospinError({ code, message: prefix });
  }
  return decoded;
});

function decodeFactRecords(props: {
  fields: NonNullable<ReturnType<typeof factSchemas>>;
  input: { identity: unknown; access: unknown };
  code: IFactError;
}) {
  const { fields, input, code } = props;
  return Effect.all({
    identity: decodeFactRecord({
      fields: fields.identity,
      input: input.identity,
      record: 'identity',
      code,
    }),
    access:
      input.access === undefined
        ? Effect.undefined
        : decodeFactRecord({
            fields: fields.access,
            input: input.access,
            record: 'access',
            code,
          }),
  });
}

const adaptFactRecord = Effect.fn('adaptActorFactRecord')(function* (props: {
  fields: IFactSchema;
  input: IFactRecord;
  adapter: typeof ActorAdapter.Type | undefined;
  record: IFactName;
}) {
  const { fields, input, adapter, record } = props;
  const output = adapter
    ? yield* Effect.try({
        try: () =>
          adapter(
            mapFactValues(input, value =>
              record === 'access' && value !== Unrecorded
                ? structuredClone(value)
                : cloneDeep(value),
            ),
          ),
        catch: () => makeZerospinError('actor-facts-adapter-failed'),
      })
    : input;
  if (output === AdapterRefused) {
    return yield* Effect.fail(AdapterRefused);
  }
  return yield* decodeFactRecord({
    fields,
    input: output,
    record,
    project: true,
    code: adapter
      ? 'actor-facts-adapter-output-invalid'
      : 'actor-facts-adapter-missing',
  });
});

const actorFactSteps = Effect.fn('actorFactSteps')(function* (
  newest: IActor,
  fromVersion: number,
  toVersion: number,
) {
  const upward = fromVersion < toVersion;
  const oldestVersion = Math.min(fromVersion, toVersion);
  if (newest.version !== Math.max(fromVersion, toVersion)) {
    return yield* makeZerospinError('actor-facts-adapter-missing');
  }
  const steps = [];
  let current = newest;
  while (current.version !== oldestVersion) {
    const edge = actorUpgrades.get(current);
    if (!edge) return yield* makeZerospinError('actor-facts-adapter-missing');
    steps.push({
      destination: upward ? current : edge.previous,
      adapters: upward ? edge.up : edge.down,
    });
    current = edge.previous;
  }
  if (upward) steps.reverse();
  return { upward, current, steps };
});

/** Replay validates the original grant and protected payload before adapting its facts. */
export const adaptActorFacts = Effect.fn('adaptActorFacts')(function* (props: {
  newest: IActor;
  toVersion: number;
  fromVersion: number;
  original: IFactRecord;
  originalAccess?: IFactRecord | undefined;
}) {
  const { newest, fromVersion, toVersion, original, originalAccess } = props;
  const { upward, current, steps } = yield* actorFactSteps(
    newest,
    fromVersion,
    toVersion,
  );
  const fields = factSchemas(upward ? current : newest);
  if (!fields) return yield* makeZerospinError('actor-facts-invalid');
  let facts = yield* decodeFactRecords({
    fields,
    input: {
      identity: original.identity,
      access: originalAccess,
    },
    code: 'actor-facts-invalid',
  });

  for (const { destination, adapters } of steps) {
    const fields = factSchemas(destination);
    if (!fields) return yield* makeZerospinError('actor-facts-invalid');
    facts = yield* Effect.all({
      identity: adaptFactRecord({
        fields: fields.identity,
        input: facts.identity,
        adapter: adapters?.identity,
        record: 'identity',
      }),
      access:
        facts.access === undefined
          ? Effect.undefined
          : adaptFactRecord({
              fields: fields.access,
              input: facts.access,
              adapter: adapters?.access,
              record: 'access',
            }),
    });
  }
  return facts;
});

// Symbols cannot cross the source Worker boundary. A recorded null is
// boxed like any other value and remains distinct from an unrecorded field.
export const PreparedFactFieldsSchema = Schema.Record(
  Schema.String,
  Schema.NullOr(Schema.Struct({ value: Schema.Unknown })),
);
export function prepareFactFields(fields: IFactRecord) {
  return mapFactValues(fields, value =>
    value === Unrecorded ? null : { value },
  );
}

export function readPreparedFactFields(
  fields: typeof PreparedFactFieldsSchema.Type,
) {
  return mapFactValues(fields, field =>
    field === null ? Unrecorded : field.value,
  );
}

export const DownFactsSchema = Schema.Struct({
  actorVersion: VersionSchema,
  identity: PreparedFactFieldsSchema,
  access: Schema.NullOr(PreparedFactFieldsSchema),
});

/** A pinned older release has no access to the newer Actor's down adapters. */
export const prepareDownFacts = Effect.fn('prepareDownFacts')(
  function* (props: {
    actor: IActor | undefined;
    original: IFactRecord | undefined;
    originalAccess?: IFactRecord | undefined;
    receivingActorVersion: number | null;
  }) {
    const { actor, original, originalAccess, receivingActorVersion } = props;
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
      originalAccess,
    });
    return {
      actorVersion: receivingActorVersion,
      identity: prepareFactFields(facts.identity),
      access:
        facts.access === undefined ? null : prepareFactFields(facts.access),
    };
  },
);

/** Keep the receiving guard’s private access separate from its verified identity. */
export const receivingActorFacts = Effect.fn('receivingActorFacts')(
  function* (props: {
    actor: IActor | undefined;
    source?: IActor | undefined;
    fromVersion: number;
    original: IFactRecord | undefined;
    originalAccess?: IFactRecord | undefined;
    downFacts?: typeof DownFactsSchema.Type | null;
  }) {
    const { actor, source, fromVersion, original, originalAccess, downFacts } =
      props;
    const fields = actor && factSchemas(actor);
    if (!actor || !fields || !original) {
      return { actorClaims: original, identity: undefined, access: undefined };
    }
    let actorClaims: IFactRecord;
    let access: IFactRecord | undefined;
    let identity: IFactRecord;
    if (fromVersion > actor.version && !source) {
      if (
        downFacts?.actorVersion !== actor.version ||
        (originalAccess !== undefined && downFacts.access === null)
      ) {
        return yield* makeZerospinError('actor-facts-adapter-missing');
      }
      const adapted = yield* decodeFactRecords({
        fields,
        input: {
          identity: readPreparedFactFields(downFacts.identity),
          access:
            downFacts.access === null
              ? undefined
              : readPreparedFactFields(downFacts.access),
        },
        code: 'actor-facts-adapter-output-invalid',
      });
      ({ identity, access } = adapted);
      actorClaims = { identity };
    } else {
      const adapted = yield* adaptActorFacts({
        newest: source && fromVersion > actor.version ? source : actor,
        fromVersion,
        toVersion: actor.version,
        original,
        originalAccess,
      });
      ({ identity, access } = adapted);
      actorClaims =
        fromVersion === actor.version
          ? { ...original, identity }
          : { identity };
    }
    return { actorClaims, identity, access };
  },
);
