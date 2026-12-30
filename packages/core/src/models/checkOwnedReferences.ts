import type { IShape } from '@zerospin/shapes';
import { mapValues } from 'es-toolkit';

import type { IModelSpec } from './types.ts';

// A publisher can remove a selected row at any time. A local foreign key
// must never make that required update depend on a consumer's own writes.
export function checkOwnedReferences(
  model: {
    modelName: string;
    propertiesShape: IShape | IModelSpec['propertiesShape'];
  },
  subscribedTables: ReadonlySet<string>,
) {
  if (!subscribedTables.size) return true;
  let conflict: string | undefined;
  mapValues(model.propertiesShape, (descriptor, field) => {
    if (descriptor && 'references' in descriptor && descriptor.references) {
      const { tableName } = descriptor.references;
      if (subscribedTables.has(tableName.toLowerCase())) {
        conflict ??= `Owned field ${model.modelName}.${field} cannot reference subscribed model ${tableName}`;
      }
    }
  });
  return conflict ?? true;
}
