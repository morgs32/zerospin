import * as Schema from 'effect/Schema';
import { mapValues } from 'es-toolkit';

import {
  applyActorChanges,
  assertActorGrantTransition,
} from '../actor/upgradeActor.ts';
import type { IAnyAggregateRelease } from '../aggregate/types.ts';
import type { IAnyAggregateActorRelease } from '../aggregateActor/types.ts';
import type {
  ICapturedSelections,
  IQueryDbVersion,
  IQuerySelections,
} from '../models/make/makeQueryDbVersion.ts';
import type { IAnyServiceRelease } from '../service/types.ts';
import type { IAnyServiceActorRelease } from '../serviceActor/types.ts';

import { patchRecord, type IPatched } from './patchRecord.ts';
import { authoredSystemActors } from './subscriptions.ts';
import { VersionSchema } from './VersionSchema.ts';

type IRelease = IAnyAggregateRelease | IAnyServiceRelease;
type IActor = IAnyAggregateActorRelease | IAnyServiceActorRelease;

export type IPredecessor<RELEASE> =
  | { readonly branchFrom: RELEASE; readonly rebuildFrom?: never }
  | { readonly rebuildFrom: RELEASE; readonly branchFrom?: never };

export type IActorChanges<ACTOR extends IActor> = Readonly<
  Record<string, ACTOR | null | { actor: ACTOR; selections: unknown }>
>;

// The adopted Actor determines the query scope of its new selections.
export type IActorBindings<BINDINGS extends Readonly<Record<string, IActor>>> =
  {
    [K in keyof BINDINGS]:
      | BINDINGS[K]
      | null
      | {
          actor: BINDINGS[K];
          selections: (
            db: IQueryDbVersion<BINDINGS[K]['db']['models']>,
          ) => IQuerySelections;
        };
  };

type IAdopted<CHANGE> = CHANGE extends {
  actor: infer A extends IActor;
  selections: (...args: never[]) => infer S extends IQuerySelections;
}
  ? Omit<A, 'selections' | 'capturedSelections'> & {
      readonly selections: IPatched<A['selections'], S>;
      readonly capturedSelections: IPatched<
        A['capturedSelections'],
        ICapturedSelections<A['db']['models'], S>
      >;
    }
  : CHANGE;

export type IAdoptedActors<FROM extends IRelease, CHANGES> = IPatched<
  FROM['actors'],
  {
    [K in keyof CHANGES]: IAdopted<CHANGES[K]>;
  }
>;

export type IReleaseContracts<FROM extends IRelease, CONTRACTS> = IPatched<
  FROM['contracts'] & FROM['scheduled'],
  CONTRACTS
>;

const PatchSchema = Schema.Record(Schema.String, Schema.Unknown);
const ChangesSchema = Schema.Struct({
  version: VersionSchema,
  aggregateApiGrants: Schema.optionalKey(Schema.Unknown),
  layer: Schema.optionalKey(Schema.Unknown),
  actors: Schema.optionalKey(PatchSchema),
  contracts: Schema.optionalKey(PatchSchema),
  models: Schema.optionalKey(PatchSchema),
  external: Schema.optionalKey(PatchSchema),
  extensions: Schema.optionalKey(PatchSchema),
  api: Schema.optionalKey(PatchSchema),
});

export function predecessor(props: {
  branchFrom?: unknown;
  rebuildFrom?: unknown;
}) {
  if (
    Object.hasOwn(props, 'branchFrom') === Object.hasOwn(props, 'rebuildFrom')
  ) {
    throw new Error(
      'An upgrade requires exactly one of branchFrom or rebuildFrom',
    );
  }
  return props.branchFrom ?? props.rebuildFrom;
}

/** Patch authored release declarations independently of the Actors. */
export function upgradeRelease<A extends IActor>(
  from: IRelease,
  changes: unknown,
  actorSchema: Schema.Decoder<A>,
) {
  const { models, actors, contracts, external, api, extensions, ...fields } =
    Schema.decodeUnknownSync(ChangesSchema, { onExcessProperty: 'error' })(
      changes,
    );
  const decodeActor = Schema.decodeUnknownSync(actorSchema);
  const adopt = Schema.decodeUnknownSync(
    Schema.Struct({
      actor: actorSchema,
      selections: Schema.declare(
        (value: unknown): value is (db: A['db']) => unknown =>
          typeof value === 'function',
      ),
    }),
    { onExcessProperty: 'error' },
  );
  const replacements = mapValues(actors ?? {}, value => {
    if (value === null) return null;
    if (typeof value === 'object' && value !== null && 'actor' in value) {
      const binding = adopt(value);
      return decodeActor(
        applyActorChanges(binding.actor, {
          version: binding.actor.version,
          selections: binding.selections(binding.actor.db),
        }),
      );
    }
    return decodeActor(value);
  });
  const current: Record<string, IActor> = { ...from.actors };
  if (current.system && Object.keys(from.subscriptions).length) {
    const original = authoredSystemActors.get(current.system);
    if (original) current.system = original;
    else delete current.system;
  }
  const nextActors = patchRecord<IActor>(current, replacements);
  mapValues(current, (actor, name) => {
    assertActorGrantTransition(actor, nextActors[name]);
  });
  return {
    ...(from.layer === undefined ? {} : { layer: from.layer }),
    ...(from.aggregateApiGrants === undefined
      ? {}
      : { aggregateApiGrants: from.aggregateApiGrants }),
    ...fields,
    actors: nextActors,
    contracts: patchRecord<unknown>(
      { ...from.contracts, ...from.scheduled },
      contracts,
    ),
    models: patchRecord<unknown>(from.models, models),
    external: patchRecord<unknown>(from.external, external),
    api: patchRecord<unknown>(from.api, api),
    extensions: patchRecord<unknown>(from.extensions, extensions),
  };
}
