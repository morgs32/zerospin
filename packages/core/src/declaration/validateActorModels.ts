import { mapValues } from 'es-toolkit';

import { assertValidModels } from '../models/assertValidModels.ts';
import type { IModelSources } from '../models/selectionModels.ts';
import type { IAnyModels } from '../models/types.ts';

import { validateModelVisibility } from './validateModelVisibility.ts';

export function validateActorModels(
  props: IModelSources & {
    actorName: string;
    exposedModels: IAnyModels;
    canonicalModels: IAnyModels;
  },
): void {
  const {
    actorName,
    exposedModels,
    canonicalModels,
    serviceModels,
    aggregateModels,
  } = props;
  assertValidModels({
    models: exposedModels,
    serviceModels,
    aggregateModels,
    context: `Actor ${actorName}`,
    projected: true,
  });
  mapValues(exposedModels, (model, modelName) =>
    validateModelVisibility({
      model,
      canonicalModel: canonicalModels[modelName],
      context: `Actor ${actorName}`,
    }),
  );
}
