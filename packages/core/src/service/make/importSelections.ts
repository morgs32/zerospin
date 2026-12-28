import * as Schema from 'effect/Schema';
import { mapValues } from 'es-toolkit';

import {
  constructServiceActor,
  ServiceActorReleaseSchema,
} from '../../actor/constructActor.ts';
import { defineServiceContract } from '../../contracts/defineServiceContract.ts';
import type { IAnyContracts } from '../../contracts/types.ts';
import {
  groupSelectionImports,
  inheritedSelectionContract,
  selectionActorProps,
} from '../../models/groupSelectionImports.ts';
import { getAggregateSelectionImport } from '../../models/importAggregateSelection.ts';
import { makeSelectionContract } from '../../models/makeSelectionContract.ts';
import {
  assertNoSelectionWrites,
  isSelectionImport,
} from '../../models/makeSelectionImport.ts';
import { prefixId } from '../../models/prefixId.ts';
import type { IAnyModels } from '../../models/types.ts';
import type { IAnyServiceRelease } from '../types.ts';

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
  const {
    actors,
    contracts,
    extensions,
    imports,
    models,
    previous,
    inheritedSystem,
    version,
  } = props;
  mapValues(models, (model, name) => {
    if (isSelectionImport(model)) {
      throw new Error(`Declare imported selection ${name} in Service imports`);
    }
  });
  assertNoSelectionWrites({ imports, contracts, extensions });
  if (!Object.keys(imports).length) return { models, actors, contracts };

  const system = actors.system;
  mapValues(imports, (_, name) => {
    if (Object.hasOwn(models, name)) {
      throw new Error(`Service import ${name} conflicts with an owned model`);
    }
  });
  const groups = groupSelectionImports({
    imports,
    system,
    contracts,
    extensions,
    getSource: getAggregateSelectionImport,
  });
  const generated = mapValues(
    groups,
    (selection, command) =>
      inheritedSelectionContract(
        previous?.actors.system?.contracts[command],
        selection,
      ) ??
      makeSelectionContract({
        definition: defineServiceContract(command),
        selection,
        // Identical IDs from two different Aggregates must never overlap.
        initialWhere: aggregateId => ({ aggregateId: { eq: aggregateId } }),
        address: (model, id, aggregateId) => ({
          resourceId: prefixId(
            model,
            `${aggregateId.length}:${aggregateId}${id}`,
          ),
          fields: { aggregateId, resourceId: id },
        }),
      }),
  );
  return {
    models: { ...models, ...imports },
    actors: {
      ...actors,
      system:
        inheritedSystem ??
        Schema.decodeUnknownSync(ServiceActorReleaseSchema)(
          constructServiceActor(
            'system',
            selectionActorProps({
              system,
              version,
              imports,
              generated,
            }),
            system,
          ),
        ),
    },
    contracts: { ...contracts, ...generated },
  };
}
