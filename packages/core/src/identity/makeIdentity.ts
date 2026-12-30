import {
  captureDescriptor,
  type IPrimitiveDescriptor,
  type IShape,
} from '@zerospin/shapes';
import { mapValues } from 'es-toolkit';

class IdentityReference {
  declare private readonly identityReference: void;
}

export type IIdentityField<
  FIELD extends IPrimitiveDescriptor = IPrimitiveDescriptor,
> = FIELD & IdentityReference;
export type IIdentityShape = Readonly<Record<string, IIdentityField>>;

export function isIdentityField(value: unknown): value is IIdentityField {
  return value instanceof IdentityReference;
}

/** Each declaration owns its field, even when two properties use the same descriptor. */
export function makeIdentity<const SHAPE extends IShape>(
  shape: keyof SHAPE extends never ? never : SHAPE,
): {
  readonly [K in keyof SHAPE]: IIdentityField<SHAPE[K]>;
};
export function makeIdentity(shape: IShape) {
  if (Object.keys(shape).length === 0) {
    throw new Error('Declare at least one identity field');
  }
  return Object.freeze(
    mapValues(shape, (field, key) => {
      if (isIdentityField(field)) return field;
      const descriptor = captureDescriptor(field);
      if (descriptor.nullable || 'defaultValue' in descriptor) {
        throw new Error(
          `Identity field ${key} must be required with no default`,
        );
      }
      return Object.freeze(Object.assign(new IdentityReference(), descriptor));
    }),
  );
}

export function protectedKeys(payload: IShape) {
  return Object.keys(payload)
    .filter(key => isIdentityField(payload[key]))
    .sort();
}
