import * as Schema from 'effect/Schema';

import { AggregateReleaseSchema } from '../aggregate/AggregateReleaseSchema.ts';
import type { IAnyAggregateRelease } from '../aggregate/types.ts';
import type { IContractRelease } from '../contracts/types.ts';
import { visibleModels } from '../models/selectionModels.ts';
import type { IAnyServiceRelease } from '../service/types.ts';
import { projectModelAndContractVersions } from '../system/make/makeSystemSpec.ts';
import { projectSortedRecord } from '../system/project/projectSortedRecord.ts';

import { executionContracts } from './assembleOwnerContracts.ts';
import { makeActorSpec } from './makeActorSpec.ts';
import { makeAggregateSpec, makeServiceSpec } from './makeReleaseSpecs.ts';
import type { ReleaseSpecSchema } from './ReleaseSpecSchemas.ts';

/** Derive the portable facts of this release directly from its native bindings. */
export function makeReleaseSpec(
  release: IAnyAggregateRelease | IAnyServiceRelease,
): typeof ReleaseSpecSchema.Type {
  // A bound codec can adapt to its authored predecessors. Its reverse link
  // can be populated by importing another release anywhere in the process.
  const lineage = new Set<IContractRelease>(
    Object.values(executionContracts(release)),
  );
  for (const contract of lineage) {
    if (contract.previous !== undefined) lineage.add(contract.previous);
  }
  const { modelVersions: models, contractVersions: contracts } =
    projectModelAndContractVersions(
      Object.values(visibleModels(release)),
      lineage,
    );
  if (Schema.is(AggregateReleaseSchema)(release)) {
    return {
      aggregate: makeAggregateSpec(release),
      contracts,
      models,
      actors: projectSortedRecord(release.actors, makeActorSpec),
    };
  }
  return {
    service: makeServiceSpec(release),
    contracts,
    models,
    actors: projectSortedRecord(release.actors, makeActorSpec),
  };
}
