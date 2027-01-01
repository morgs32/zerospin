import { makeZerospinError, mapParseError } from '@zerospin/error';
import { makeShapeCodecs } from '@zerospin/shapes';
import * as Effect from 'effect/Effect';
import * as Schema from 'effect/Schema';
import type * as SchemaAST from 'effect/SchemaAST';
import { cloneDeep, isPlainObject } from 'es-toolkit';

import { DownAdapterRefused } from '../contracts/DownAdapterRefused.ts';
import type { IContractRelease } from '../contracts/types.ts';
import { VersionSchema } from '../declaration/VersionSchema.ts';
import { directActorFacts } from '../identity/actorClaimsSchema.ts';
import type { IClaimsSchema } from '../identity/types.ts';
import { validateIdentityPayload } from '../identity/validateIdentityPayload.ts';

import type { IAnyActorRelease } from './types.ts';
import { guardFacts, Unrecorded, UnrecordedFact } from './Unrecorded.ts';

type IActor = IAnyActorRelease<'aggregate'> | IAnyActorRelease<'service'>;
type IFactRecord = Readonly<Record<string, unknown>>;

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
  claims: Schema.optionalKey(ActorAdapter),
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

function historicalFields(schema: IClaimsSchema, values: IFactRecord) {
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
  const { identity, claims } = directActorFacts(actor.authentication).fields;
  return { identity, claims, access: actor.accessSchema ?? EmptyAccess };
}

type IFactName = 'identity' | 'claims' | 'access';
type IFactError =
  | 'actor-facts-invalid'
  | 'actor-facts-adapter-missing'
  | 'actor-facts-adapter-output-invalid';

const decodeFactRecord = Effect.fn('decodeActorFactRecord')(function* (props: {
  fields: IClaimsSchema;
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
  input: { identity: unknown; claims: unknown; access: unknown };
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
    claims: decodeFactRecord({
      fields: fields.claims,
      input: input.claims,
      record: 'claims',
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
  fields: IClaimsSchema;
  input: IFactRecord;
  adapter: typeof ActorAdapter.Type | undefined;
  record: IFactName;
  upward: boolean;
}) {
  const { fields, input, adapter, record, upward } = props;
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
  if (!upward && output === DownAdapterRefused) {
    return yield* Effect.fail(DownAdapterRefused);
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
      claims: original.claims,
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
        upward,
      }),
      claims: adaptFactRecord({
        fields: fields.claims,
        input: facts.claims,
        adapter: adapters?.claims,
        record: 'claims',
        upward,
      }),
      access:
        facts.access === undefined
          ? Effect.undefined
          : adaptFactRecord({
              fields: fields.access,
              input: facts.access,
              adapter: adapters?.access,
              record: 'access',
              upward,
            }),
    });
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
  access: Schema.NullOr(PreparedFields),
});

export const ScheduledDownFactsSchema = Schema.Struct({
  actorVersion: VersionSchema,
  identity: PreparedFields,
  access: PreparedFields,
});

export const ScheduledReplayFactsSchema = Schema.Struct({
  identity: Schema.Record(Schema.String, Schema.Unknown),
  down: Schema.NullOr(ScheduledDownFactsSchema),
});

function scheduledFactSchemas(actor: IActor) {
  const shape =
    actor.ownerWide?.identityShape ?? actor.authentication?.identity;
  if (!shape) return;
  const { portableCompleteCodec } = makeShapeCodecs(shape);
  return {
    identity: Schema.Struct(
      mapFactValues(portableCompleteCodec.fields, Schema.toType),
    ),
    portableIdentity: portableCompleteCodec,
    access: actor.accessSchema ?? EmptyAccess,
  };
}

export const adaptScheduledActorFacts = Effect.fn('adaptScheduledActorFacts')(
  function* (props: {
    newest: IActor;
    fromVersion: number;
    toVersion: number;
    identity: IFactRecord;
    access: IFactRecord;
  }) {
    const { newest, fromVersion, toVersion, identity, access } = props;
    const { upward, current, steps } = yield* actorFactSteps(
      newest,
      fromVersion,
      toVersion,
    );
    const fields = scheduledFactSchemas(upward ? current : newest);
    if (!fields) return yield* makeZerospinError('actor-facts-invalid');
    let facts = yield* Effect.all({
      identity: decodeFactRecord({
        fields: fields.identity,
        input: identity,
        record: 'identity',
        code: 'actor-facts-invalid',
      }),
      access: decodeFactRecord({
        fields: fields.access,
        input: access,
        record: 'access',
        code: 'actor-facts-invalid',
      }),
    });
    for (const { destination, adapters } of steps) {
      const next = scheduledFactSchemas(destination);
      if (!next) return yield* makeZerospinError('actor-facts-invalid');
      facts = yield* Effect.all({
        identity: adaptFactRecord({
          fields: next.identity,
          input: facts.identity,
          record: 'identity',
          adapter: adapters?.identity,
          upward,
        }),
        access: adaptFactRecord({
          fields: next.access,
          input: facts.access,
          record: 'access',
          adapter: adapters?.access,
          upward,
        }),
      });
    }
    return facts;
  },
);

export const prepareScheduledDownFacts = Effect.fn('prepareScheduledDownFacts')(
  function* (
    actor: IActor,
    receivingVersion: number | null,
    identity: IFactRecord,
    access: IFactRecord,
  ) {
    if (receivingVersion === null || receivingVersion >= actor.version)
      return null;
    const facts = yield* adaptScheduledActorFacts({
      newest: actor,
      fromVersion: actor.version,
      toVersion: receivingVersion,
      identity,
      access,
    });
    const { current } = yield* actorFactSteps(
      actor,
      actor.version,
      receivingVersion,
    );
    const fields = scheduledFactSchemas(current);
    if (!fields) return yield* makeZerospinError('actor-facts-invalid');
    const portable = yield* Effect.all(
      mapFactValues(facts.identity, (value, name) => {
        const field = fields.portableIdentity.fields[name];
        if (!field)
          return Effect.fail(
            makeZerospinError('actor-facts-adapter-output-invalid'),
          );
        if (value === Unrecorded) return Effect.succeed(null);
        return Schema.encodeEffect(field)(value).pipe(
          mapParseError({
            code: 'actor-facts-adapter-output-invalid',
            prefix: 'Invalid adapted scheduled identity',
          }),
          Effect.map(value => ({ value })),
        );
      }),
    );
    const prepare = (value: unknown) =>
      value === Unrecorded ? null : { value };
    return {
      actorVersion: receivingVersion,
      identity: portable,
      access: mapFactValues(facts.access, prepare),
    };
  },
);

export const receivingScheduledActorFacts = Effect.fn(
  'receivingScheduledActorFacts',
)(function* (
  actor: IActor,
  version: number,
  identity: IFactRecord,
  access: IFactRecord,
  down: typeof ScheduledDownFactsSchema.Type | null | undefined,
) {
  if (version <= actor.version) {
    const { current } = yield* actorFactSteps(actor, version, actor.version);
    const fields = scheduledFactSchemas(current);
    if (!fields) return yield* makeZerospinError('actor-facts-invalid');
    const decoded = yield* Schema.decodeUnknownEffect(fields.portableIdentity)(
      identity,
      { onExcessProperty: 'error' },
    ).pipe(
      mapParseError({
        code: 'actor-facts-invalid',
        prefix: 'Invalid retained scheduled identity',
      }),
    );

    return yield* adaptScheduledActorFacts({
      newest: actor,
      fromVersion: version,
      toVersion: actor.version,
      identity: decoded,
      access,
    });
  }
  const fields = scheduledFactSchemas(actor);
  if (!fields || down?.actorVersion !== actor.version) {
    return yield* makeZerospinError('actor-facts-adapter-missing');
  }
  const restore = (field: (typeof PreparedFields.Type)[string]) =>
    field === null ? Unrecorded : field.value;
  const decoded = yield* Effect.all(
    mapFactValues(down.identity, (value, name) => {
      const field = fields.portableIdentity.fields[name];
      if (!field)
        return Effect.fail(
          makeZerospinError('actor-facts-adapter-output-invalid'),
        );
      return value === null
        ? Effect.succeed(Unrecorded)
        : Schema.decodeUnknownEffect(field)(value.value).pipe(
            mapParseError({
              code: 'actor-facts-adapter-output-invalid',
              prefix: 'Invalid adapted scheduled identity',
            }),
          );
    }),
  );
  return yield* Effect.all({
    identity: decodeFactRecord({
      fields: fields.identity,
      input: decoded,
      record: 'identity',
      code: 'actor-facts-adapter-output-invalid',
    }),
    access: decodeFactRecord({
      fields: fields.access,
      input: mapFactValues(down.access, restore),
      record: 'access',
      code: 'actor-facts-adapter-output-invalid',
    }),
  });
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
    const prepare = (value: unknown) =>
      value === Unrecorded ? null : { value };
    return {
      actorVersion: receivingActorVersion,
      identity: mapFactValues(facts.identity, prepare),
      claims: mapFactValues(facts.claims, prepare),
      access:
        facts.access === undefined
          ? null
          : mapFactValues(facts.access, prepare),
    };
  },
);

/** Keep the receiving guard’s private access separate from its identity and claims. */
export const receivingActorFacts = Effect.fn('receivingActorFacts')(
  function* (props: {
    actor: IActor | undefined;
    source?: IActor | undefined;
    fromVersion: number;
    original: IFactRecord | undefined;
    originalAccess?: IFactRecord | undefined;
    downFacts?: typeof DownFactsSchema.Type | null;
    contract: IContractRelease;
    payload: unknown;
  }) {
    const {
      actor,
      source,
      fromVersion,
      original,
      originalAccess,
      downFacts,
      contract,
      payload,
    } = props;
    const fields = actor && factSchemas(actor);
    if (!actor || !fields || !original) {
      return { actorClaims: original, access: undefined };
    }
    let actorClaims: IFactRecord;
    let access: IFactRecord | undefined;
    if (fromVersion > actor.version && !source) {
      if (
        downFacts?.actorVersion !== actor.version ||
        (originalAccess !== undefined && downFacts.access === null)
      ) {
        return yield* makeZerospinError('actor-facts-adapter-missing');
      }
      const restore = (field: (typeof PreparedFields.Type)[string]) =>
        field === null ? Unrecorded : field.value;
      const adapted = yield* decodeFactRecords({
        fields,
        input: {
          identity: mapFactValues(downFacts.identity, restore),
          claims: mapFactValues(downFacts.claims, restore),
          access:
            downFacts.access === null
              ? undefined
              : mapFactValues(downFacts.access, restore),
        },
        code: 'actor-facts-adapter-output-invalid',
      });
      const { identity, claims } = adapted;
      access = adapted.access;
      actorClaims = { identity, claims };
    } else {
      const adapted = yield* adaptActorFacts({
        newest: source && fromVersion > actor.version ? source : actor,
        fromVersion,
        toVersion: actor.version,
        original,
        originalAccess,
      });
      const { identity, claims } = adapted;
      access = adapted.access;
      actorClaims =
        fromVersion === actor.version
          ? { ...original, identity, claims }
          : { identity, claims };
    }
    yield* validateIdentityPayload({
      actor,
      contract,
      claims: actorClaims,
      payload,
      requireBindings: false,
    });
    return { actorClaims, access };
  },
);
