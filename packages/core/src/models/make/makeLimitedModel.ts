import type { IShape } from '@zerospin/shapes';

import { makeModel } from './makeModel.ts';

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
  return makeModel<MODEL_NAME, ABBREVIATION, ATTRIBUTES, VERSION>(props);
}
