import * as Schema from 'effect/Schema';
import { mapValues } from 'es-toolkit';

import {
  applyActorChanges,
  assertActorGrantTransition,
} from '../actor/upgradeActor.ts';
import type { IAnyAggregateRelease } from '../aggregate/types.ts';
import type { IAnyAggregateActorRelease } from '../aggregateActor/types.ts';
import type { IGrantedContracts } from '../contracts/types.ts';
import type {
  ICapturedSelections,
  IQueryDbVersion,
  IQuerySelections,
} from '../models/make/makeQueryDbVersion.ts';
import { isSelectionCommand } from '../models/selectionInput.ts';
import type { IAnyServiceRelease } from '../service/types.ts';
import type { IAnyServiceActorRelease } from '../serviceActor/types.ts';

import { patchRecord, type IPatched } from './patchRecord.ts';
import { VersionSchema } from './VersionSchema.ts';

type IRelease = IAnyAggregateRelease | IAnyServiceRelease;
type IActor = IAnyAggregateActorRelease | IAnyServiceActorRelease;

export type IPredecessor<RELEASE> =
  | { readonly branchFrom: RELEASE; readonly rebuildFrom?: never }
  | { readonly rebuildFrom: RELEASE; readonly branchFrom?: never };

export type IActorChanges<ACTOR extends IActor> = Readonly<
  Record<
    string,
    | ACTOR
    | null
    | {
        actor: ACTOR;
        selections: (
          db: IQueryDbVersion<ACTOR['db']['models']>,
        ) => IQuerySelections;
      }
  >
>;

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

export type IReleaseModels<
  FROM extends IRelease,
  ACTORS extends Record<string, IActor>,
  MODELS,
> = IPatched<
  IPatched<
    IGrantedContracts<ACTORS[keyof ACTORS]['db']['models']>,
    FROM['models']
  >,
  MODELS
>;

export type IReleaseContracts<
  FROM extends IRelease,
  ACTORS extends Record<string, IActor>,
  EXTERNAL,
  CONTRACTS,
> = IPatched<
  IPatched<
    FROM['contracts'],
    IGrantedContracts<
      | EXTERNAL
      | ACTORS[keyof ACTORS]['contracts']
      | ACTORS[keyof ACTORS]['deprecated']['contracts']
    >
  >,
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

/** Carry inventory forward independently of any one grant. A replacement grant
 * supplies the new canonical version unless the owner explicitly chose one. */
export function upgradeRelease<A extends IActor>(
  from: IRelease,
  changes: unknown,
  actorSchema: Schema.Decoder<A>,
  authored?: Pick<IRelease, 'models' | 'actors'>,
  sources: Readonly<Record<string, { actor: { exposedModels?: object } }>> = {},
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
  const current = authored ?? from;
  const nextActors = patchRecord<IActor>(current.actors, replacements);
  mapValues(current.actors, (actor, name) => {
    assertActorGrantTransition(actor, nextActors[name]);
  });
  const nextExternal = patchRecord<unknown>(from.external, external);
  const inventory = patchRecord<unknown>(from.contracts, contracts);
  if (authored) {
    for (const name of Object.keys(from.contracts)) {
      if (isSelectionCommand(name) && !Object.hasOwn(contracts ?? {}, name)) {
        delete inventory[name];
      }
    }
  }
  // An Actor's query scope cannot turn previously or newly subscribed rows
  // into owned models when a release is upgraded.
  const subscribedNames = new Set([
    ...Object.values(from.subscriptions).flatMap(({ actor }) =>
      Object.keys(actor.exposedModels),
    ),
    ...Object.values(sources).flatMap(({ actor }) =>
      Object.keys(actor.exposedModels ?? {}),
    ),
  ]);
  const actorModels: Record<string, unknown> = Object.create(null);
  const grants = new Set([...Object.keys(nextExternal)]);
  mapValues(nextActors, actor => {
    mapValues(actor.db.models, (model, name) => {
      if (!subscribedNames.has(name)) actorModels[name] = model;
    });
    for (const key of Object.keys(actor.contracts)) grants.add(key);
    for (const key of Object.keys(actor.deprecated.contracts)) grants.add(key);
  });
  for (const key of grants) {
    if (contracts?.[key] === null) {
      throw new Error(`Cannot remove granted contract "${key}"`);
    }
    if (!Object.hasOwn(contracts ?? {}, key)) delete inventory[key];
  }
  return {
    ...(from.layer === undefined ? {} : { layer: from.layer }),
    ...(from.aggregateApiGrants === undefined
      ? {}
      : { aggregateApiGrants: from.aggregateApiGrants }),
    ...fields,
    actors: nextActors,
    contracts: inventory,
    models: patchRecord<unknown>({ ...actorModels, ...current.models }, models),
    external: nextExternal,
    api: patchRecord<unknown>(from.api, api),
    extensions: patchRecord<unknown>(from.extensions, extensions),
  };
}
