import { mapValues } from 'es-toolkit';

export type IPatch<MAP> = Readonly<Record<string, MAP[keyof MAP] | null>>;

export type IKeyedChanges<MAP> = {
  readonly [K in keyof MAP]?: MAP[K] | null;
};

export type IPatched<PREVIOUS, PATCH> = Omit<PREVIOUS, keyof PATCH> & {
  readonly [K in keyof PATCH as PATCH[K] extends null ? never : K]: NonNullable<
    PATCH[K]
  >;
};

export type IExistingRemovals<PREVIOUS, PATCH> = {
  readonly [K in keyof PATCH]: PATCH[K] extends null
    ? K extends keyof PREVIOUS
      ? null
      : never
    : PATCH[K];
};

/** Omitted keys survive. Only an explicit null can remove a declaration. */
export function patchRecord<T>(
  previous: Readonly<Record<string, T>>,
  changes: Readonly<Record<string, T | null>> = {},
): Record<string, T> {
  const next: Record<string, T> = Object.assign(Object.create(null), previous);
  mapValues(changes, (value, key) => {
    if (value === null) {
      if (!Object.hasOwn(previous, key)) {
        throw new Error(`Cannot remove unknown declaration "${key}"`);
      }
      delete next[key];
    } else {
      next[key] = value;
    }
  });
  return next;
}
