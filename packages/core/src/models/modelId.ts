import { captureDescriptor, PrimitiveKind } from '@zerospin/shapes';
import * as Schema from 'effect/Schema';

import { ModelIdentitySchema } from './defineModel.ts';

export type IModelIdOptions = {
  model: typeof ModelIdentitySchema.Type;
  nullable?: boolean | undefined;
  unique?: boolean | undefined;
};

/** Describe a stable model's ID value without a local relationship. */
export function modelId<const PROPS extends IModelIdOptions>(props: PROPS) {
  Schema.decodeUnknownSync(
    Schema.Struct({
      model: ModelIdentitySchema,
      nullable: Schema.optionalKey(Schema.UndefinedOr(Schema.Boolean)),
      unique: Schema.optionalKey(Schema.UndefinedOr(Schema.Boolean)),
    }),
    { onExcessProperty: 'error' },
  )(props);
  const { model, ...options } = props;
  const abbreviation: PROPS['model']['abbreviation'] = model.abbreviation;
  return captureDescriptor({
    ...options,
    kind: PrimitiveKind.Id,
    abbreviation,
  });
}
