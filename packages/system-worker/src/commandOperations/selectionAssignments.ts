import { makeDbConfig } from '@zerospin/core/drizzle/make/makeDbConfig/makeDbConfig';
import type { ITx } from '@zerospin/core/drizzle/types';
import type { ISelectionBinding } from '@zerospin/core/models/selectionBinding';
import type { ISelectionInput } from '@zerospin/core/models/selectionInput';
import { makeZerospinError } from '@zerospin/error';
import { makeTable, primitives } from '@zerospin/shapes';
import { and, asc, desc, eq } from 'drizzle-orm';
import * as Effect from 'effect/Effect';

// Commands own their inputs. This index survives compaction so a retry can
// find the original assignment and readiness can check every covered command.
export const selectionAssignmentDbConfig = makeDbConfig({
  tables: {
    selectionAssignments: makeTable({
      name: 'selectionAssignments',
      shape: {
        systemId: primitives.text(),
        aggregateName: primitives.text(),
        aggregateVersion: primitives.integer(),
        aggregateId: primitives.text(),
        serviceName: primitives.text(),
        serviceVersion: primitives.integer(),
        actorName: primitives.text(),
        actorVersion: primitives.integer(),
        namespace: primitives.text(),
        sourceIndex: primitives.integer(),
        destinationIndex: primitives.integer({ primaryKey: true }),
        id: primitives.id({ abbreviation: 'cmd' }),
      },
      indexes: [
        {
          name: 'selection_assignment_order',
          columns: [
            'systemId',
            'aggregateName',
            'aggregateVersion',
            'aggregateId',
            'serviceName',
            'serviceVersion',
            'actorName',
            'actorVersion',
            'namespace',
            'sourceIndex',
          ],
          unique: true,
        },
      ],
    }),
  },
});

const table = selectionAssignmentDbConfig.schema.selectionAssignments;

function subscriptionWhere(binding: ISelectionBinding) {
  return and(
    eq(table.systemId, binding.systemId),
    eq(table.aggregateName, binding.aggregateName),
    eq(table.aggregateVersion, binding.aggregateVersion),
    eq(table.aggregateId, binding.aggregateId),
    eq(table.serviceName, binding.serviceName),
    eq(table.serviceVersion, binding.serviceVersion),
    eq(table.actorName, binding.actorName),
    eq(table.actorVersion, binding.actorVersion),
    eq(table.namespace, binding.namespace),
  );
}

/** The first admitted input wins even when a later offer carries a newer
 * snapshot. Only deltas are keyed by the offered position. */
export const readSelectionPosition = Effect.fn('readSelectionPosition')(
  function* (tx: ITx, binding: ISelectionBinding, input: ISelectionInput) {
    const where = subscriptionWhere(binding);
    const { destinationIndex, sourceIndex, id } = table;
    const assignments = () =>
      tx.select({ destinationIndex, sourceIndex, id }).from(table);
    if (input._tag === 'Initial') {
      return assignments()
        .where(where)
        .orderBy(asc(sourceIndex))
        .limit(1)
        .get();
    }
    const previous = assignments()
      .where(where)
      .orderBy(desc(sourceIndex))
      .limit(1)
      .get();
    if (previous && previous.sourceIndex >= input.sourceIndex) {
      const prior = assignments()
        .where(and(where, eq(sourceIndex, input.sourceIndex)))
        .get();
      if (prior) return prior;
    }
    if (previous?.sourceIndex !== input.previousSourceIndex) {
      return yield* makeZerospinError('selection-predecessor-mismatch');
    }
    return undefined;
  },
);
