import type { IShape } from '@zerospin/shapes';

import { makeModel } from './makeModel.ts';

const limitedModels = new WeakSet<object>();

export function isLimitedModel(model: object): boolean {
  return limitedModels.has(model);
}

export function makeLimitedModel<
  MODEL_NAME extends string,
  ABBREVIATION extends string,
  ATTRIBUTES extends IShape,
  const VERSION extends number,
>(
  props: Parameters<
    typeof makeModel<MODEL_NAME, ABBREVIATION, ATTRIBUTES, VERSION>
  >[0],
) {
  if (Object.hasOwn(props, 'propertiesShape')) {
    throw new Error(
      'Limited models expose authored attributes and framework fields only',
    );
  }
  const model = makeModel<MODEL_NAME, ABBREVIATION, ATTRIBUTES, VERSION>(props);
  limitedModels.add(model);
  return model;
}
