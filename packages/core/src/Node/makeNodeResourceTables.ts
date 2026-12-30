import { makeDrizzleSchemaFromTable } from '@zerospin/shapes';
import { mapValues } from 'es-toolkit';

import { resourceTable } from '../models/selectionModels.ts';

import type { INodeSessionModels } from './types.ts';

export function makeNodeResourceTables(sessionDefinition: INodeSessionModels) {
  const { models } = sessionDefinition;
  return mapValues(models, (model, name) => {
    if (
      name !== model.modelName ||
      ['commands', 'nodeMetadata'].includes(name)
    ) {
      throw new Error(`Invalid node resource table: ${name}`);
    }
    const table = resourceTable(sessionDefinition, model);
    return table === model.table
      ? model.drizzleSchema
      : makeDrizzleSchemaFromTable(table);
  });
}
