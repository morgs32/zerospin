import { mapParseError } from '@zerospin/error';
import type { IShape } from '@zerospin/shapes';
import * as Effect from 'effect/Effect';
import * as Schema from 'effect/Schema';
import { isEqual, mapValues, pick } from 'es-toolkit';

import {
  constructServiceActor,
  ServiceActorReleaseSchema,
} from '../../actor/constructActor.ts';
import { defineServiceContract } from '../../contracts/defineServiceContract.ts';
import { makeContract } from '../../contracts/make/makeContract.ts';
import { modelOperationDefinitions } from '../../contracts/modelOperationDefinitions.ts';
import { getOperationLeaves } from '../../contracts/operationSchema.ts';
import type {
  IAnyContracts,
  IServiceContracts,
} from '../../contracts/types.ts';
import {
  getAggregateSelectionImport,
  selectionCommandName,
  selectionPayload,
} from '../../models/importAggregateSelection.ts';
import { makeQueryDbVersion } from '../../models/make/makeQueryDbVersion.ts';
import { prefixId } from '../../models/prefixId.ts';
import { ResourceEnvelopeJsonCodec } from '../../models/ResourceEnvelopeJsonCodec.ts';
import type { IAnyModels, IModel } from '../../models/types.ts';
import type { IAnyServiceRelease } from '../types.ts';

function makeSelectionContract(model: IModel<IShape>, source: IModel) {
  const commandName = selectionCommandName(model.modelName);
  const definitions = modelOperationDefinitions(model);
  const decode = Schema.decodeUnknownEffect(source.resourceJsonCodec, {
    onExcessProperty: 'error',
  });
  const fields = Object.keys(model.attributes);
  const sourceFields = Object.keys(source.attributes);
  return makeContract({
    definition: defineServiceContract(commandName),
    version: 1,
    payload: selectionPayload,
    models: { [model.modelName]: { model, fields } },
    operations: {
      create: definitions.create,
      update: definitions.update,
      remove: definitions.delete,
    },
    program: Effect.fn(commandName)(function* ({ db, payload, operations }) {
      const { aggregateId, upserted, deleted } = payload;
      // Length-delimited keys keep the same local ID in distinct Aggregates independent.
      const key = (id: string) =>
        prefixId(model, `${aggregateId.length}:${aggregateId}${id}`);
      for (const id of deleted) {
        const resourceId = key(id);
        if (yield* db.findFirst(model, { where: { id: { eq: resourceId } } })) {
          yield* operations.remove({ resourceId });
        }
      }
      for (const resource of upserted) {
        const decoded = yield* Schema.encodeEffect(ResourceEnvelopeJsonCodec)(
          resource,
        ).pipe(
          Effect.flatMap(row => decode(row)),
          mapParseError({
            code: 'projection-projected-resource-invalid',
            prefix: 'Invalid published resource',
          }),
        );
        const attributes = {
          ...pick(decoded, sourceFields),
          aggregateId,
          resourceId: resource.id,
        };
        const resourceId = key(resource.id);
        const current = yield* db.findFirst(model, {
          where: { id: { eq: resourceId } },
        });
        if (!current) {
          yield* operations.create({ resourceId, attributes });
        } else if (!isEqual(pick(current, fields), attributes)) {
          yield* operations.update({ resourceId, attributes });
        }
      }
    }),
  });
}

/** Compile grants after author validation so only the framework can bind import operations. */
export function bindSelectionImports(props: {
  version: number;
  imports: IAnyModels;
  models: IAnyModels;
  actors: IAnyServiceRelease['actors'];
  contracts: IAnyContracts;
  extensions: IAnyServiceRelease['extensions'];
  previous: IAnyServiceRelease | undefined;
  inheritedSystem: IAnyServiceRelease['actors'][string] | undefined;
}) {
  const { actors, contracts, extensions, imports, models, previous } = props;
  mapValues(models, (model, name) => {
    if (getAggregateSelectionImport(model)) {
      throw new Error(`Declare imported selection ${name} in Service imports`);
    }
  });
  for (const declaration of [
    ...Object.values(contracts),
    ...Object.values(extensions),
  ]) {
    for (const operation of getOperationLeaves(declaration.operations)) {
      if (
        'model' in operation &&
        getAggregateSelectionImport(operation.model)
      ) {
        throw new Error(
          `Imported selection ${operation.model.modelName} is read-only`,
        );
      }
    }
  }
  if (!Object.keys(imports).length) return { models, actors, contracts };

  const system = actors.system;
  const generated: Record<string, IServiceContracts[string]> =
    Object.create(null);
  mapValues(imports, (model, name) => {
    const source = getAggregateSelectionImport(model);
    if (!source || name !== model.modelName) {
      throw new Error(
        `Service import ${name} must name its imported Aggregate selection`,
      );
    }
    if (Object.hasOwn(models, name)) {
      throw new Error(`Service import ${name} conflicts with an owned model`);
    }
    if (system && Object.hasOwn(system.db.models, name)) {
      const selection = system.selections[name];
      if (
        system.db.models[name] !== model ||
        (selection && Object.keys(selection.options).length)
      ) {
        throw new Error(
          `Service import ${name} requires an unrestricted System selection`,
        );
      }
    }
    const command = selectionCommandName(name);
    if (
      Object.hasOwn(contracts, command) ||
      Object.hasOwn(extensions, command) ||
      Object.hasOwn(system?.guards ?? {}, command)
    ) {
      throw new Error(`Service import reserves command ${command}`);
    }
    const inherited =
      previous?.models[name] === model
        ? previous.actors.system?.contracts[command]
        : undefined;
    generated[command] =
      inherited ?? makeSelectionContract(model, source.model);
  });
  return {
    models: { ...models, ...imports },
    actors: {
      ...actors,
      system:
        props.inheritedSystem ??
        makeSelectionActor(system, props.version, imports, generated),
    },
    contracts: { ...contracts, ...generated },
  };
}

function makeSelectionActor(
  system: IAnyServiceRelease['actors'][string] | undefined,
  version: number,
  imports: IAnyModels,
  generated: IServiceContracts,
) {
  const db = makeQueryDbVersion({
    models: { ...system?.db.models, ...imports },
  });
  const actor = constructServiceActor(
    'system',
    {
      version: system?.version ?? version,
      db,
      selections: {
        ...mapValues(imports, model => db.findMany(model)),
        ...system?.selections,
      },
      contracts: { ...system?.contracts, ...generated },
      guards: system?.guards ?? {},
      deprecated: system?.deprecated ?? { contracts: {} },
    },
    system,
  );
  return Schema.decodeUnknownSync(ServiceActorReleaseSchema)(actor);
}
