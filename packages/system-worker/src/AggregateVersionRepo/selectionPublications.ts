import type { IAnyAggregateRelease } from '@zerospin/core/aggregate/types';
import { makeDbConfig } from '@zerospin/core/drizzle/make/makeDbConfig/makeDbConfig';
import { makeTx } from '@zerospin/core/drizzle/make/makeTx';
import type { ITx } from '@zerospin/core/drizzle/types';
import {
  capturePublications,
  type ISelectionPublication,
} from '@zerospin/core/models/reads/capturePublications';
import { System } from '@zerospin/core/system/System';
import { mapParseError } from '@zerospin/error';
import { makeTable, primitives } from '@zerospin/shapes';
import * as Effect from 'effect/Effect';

import { aggregateVersionRepoDbConfig } from './aggregateVersionRepoDbConfig.js';

export const publicationDbConfig = makeDbConfig({
  tables: {
    selectionPublications: makeTable({
      name: 'selectionPublications',
      shape: {
        id: primitives.text({ primaryKey: true }),
        sourceIndex: primitives.integer(),
        actorName: primitives.text(),
        actorVersion: primitives.integer(),
        modelName: primitives.text(),
        serviceName: primitives.text(),
        serviceVersion: primitives.integer(),
        commandName: primitives.text(),
        contractVersion: primitives.integer(),
        payload: primitives.text(),
      },
    }),
  },
});
const { selectionPublications } = publicationDbConfig.schema;

export function publicationTables(release: IAnyAggregateRelease) {
  return Object.values(release.actors).some(actor => actor.publication)
    ? publicationDbConfig.tables
    : {};
}

export const retainPublications = Effect.fn(
  'AggregateVersionRepo.retainPublications',
)(function* (
  tx: ITx,
  sourceIndex: number,
  changes: readonly ISelectionPublication[],
) {
  for (const change of changes) {
    const id = JSON.stringify([
      sourceIndex,
      change.actorName,
      change.modelName,
      change.command.serviceName,
      change.command.serviceVersion,
    ]);
    const { command, ...actor } = change;
    const row = yield* publicationDbConfig.tables.selectionPublications
      .encodeRow({
        id,
        sourceIndex,
        ...actor,
        ...command,
      })
      .pipe(
        mapParseError({
          code: 'aggregate-final-encode-failed',
          prefix: 'Invalid published selection',
        }),
      );
    tx.insert(selectionPublications).values(row).run();
  }
});

// A branch inherits a complete snapshot. Only the acknowledged checkpoint
// and its publication may become visible together, including after a restart.
export const completeAggregateBranch = makeTx(
  'AggregateVersionRepo.completeBranch',
)(function* (
  tx: ITx,
  release: IAnyAggregateRelease,
  key: { systemId: string; aggregateId: string },
  sourceIndex: number,
) {
  if (sourceIndex > 0) {
    const snapshot = yield* capturePublications({
      system: yield* System,
      db: tx,
      release,
      systemId: key.systemId,
      aggregateId: key.aggregateId,
      snapshot: true,
    });
    yield* retainPublications(tx, sourceIndex, yield* snapshot);
  }
  tx.update(aggregateVersionRepoDbConfig.schema.branchImport)
    .set({ acknowledged: true })
    .run();
});
