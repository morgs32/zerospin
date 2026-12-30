import { mapValues } from 'es-toolkit';

import { bindDatabaseDefinition } from '../drizzle/definition/bindDatabaseDefinition.ts';

import {
  resolveModels,
  resourceTable,
  type IModelDeclarations,
} from './selectionModels.ts';
import type { IAnyModels } from './types.ts';

/** Validate authored model metadata without constructing runtime schemas or relations. */
export function assertValidModels<MODELS extends IAnyModels>(
  props: IModelDeclarations<MODELS> & {
    context: string;
    projected?: boolean;
  },
): void {
  const { context, projected } = props;
  const sources = resolveModels(props);
  const { models } = sources;

  const tables = mapValues(models, (model, registryKey) => {
    const key = String(registryKey);
    if (model.modelName !== key) {
      throw new Error(
        `${context}: models key "${key}" must equal model.modelName "${model.modelName}"`,
      );
    }
    return resourceTable(sources, model);
  });
  bindDatabaseDefinition(tables, {
    projectedModels: projected ? models : undefined,
  });
}
