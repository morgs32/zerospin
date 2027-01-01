import type { IEncodedShape } from '@zerospin/shapes';
import { isEqual, omit } from 'es-toolkit';

const storageProperties = [
  'defaultValue',
  'primaryKey',
  'references',
  'unique',
] as const;

/** Membership supplies each identity field from the same-named model column. */
export function matchesMembershipIdentity(
  identity: IEncodedShape,
  properties: IEncodedShape,
): boolean {
  return (
    Object.keys(identity).length > 0 &&
    Object.keys(identity).every(name => {
      const member = properties[name];
      const field = identity[name];
      return (
        Object.hasOwn(properties, name) &&
        member !== undefined &&
        field !== undefined &&
        isEqual(
          omit<Record<string, unknown>, string>(member, storageProperties),
          omit<Record<string, unknown>, string>(field, storageProperties),
        )
      );
    })
  );
}
