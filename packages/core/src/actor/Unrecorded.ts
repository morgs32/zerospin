/** Only a historical adapter can explicitly identify a fact its source never recorded. */
export const Unrecorded: unique symbol = Symbol('Unrecorded');
export type IHistoricalFields<T> = {
  readonly [K in keyof T]: T[K] | typeof Unrecorded;
};

export class UnrecordedFact extends Error {}

export function readRecorded(value: unknown) {
  if (value === Unrecorded) throw new UnrecordedFact();
  return value;
}

/** Keep a guard's ordinary property reads lazy, including reads inside its Effect. */
export function guardFacts(fields: unknown) {
  if (
    !fields ||
    typeof fields !== 'object' ||
    !Object.values(fields).includes(Unrecorded)
  ) {
    return fields;
  }
  return new Proxy(fields, {
    get: (record, key) => readRecorded(Reflect.get(record, key)),
  });
}
