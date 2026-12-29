import { makeTable, primitives } from '@zerospin/shapes';

const pageColumns = ['lastIndex', 'modelName', 'resourceId'] as const;
const changes = {
  name: 'resourceChangeIndex',
  shape: {
    modelName: primitives.text(),
    resourceId: primitives.text(),
    lastIndex: primitives.integer(),
    deleted: primitives.boolean(),
    // Staged until the complete resource import can satisfy cross-page references.
    pendingResource: primitives.text({ nullable: true }),
  },
  indexes: [
    {
      name: 'resource_change_identity',
      columns: ['modelName', 'resourceId'],
      unique: true,
    },
    { name: 'resource_change_page', columns: pageColumns },
  ],
} as const;

export const resourceChangeIndex = makeTable(changes);

/** Fresh Aggregate Actor reads skip retained exits through the first page's head. */
export const actorResourceChangeIndex = makeTable({
  ...changes,
  indexes: [
    ...changes.indexes,
    {
      name: 'resource_change_live',
      columns: pageColumns,
      where: { column: 'deleted', condition: 'isZero' },
    },
  ],
});
