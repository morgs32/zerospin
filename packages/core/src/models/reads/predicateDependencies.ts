import type { IRowChanges } from '../../drizzle/rowChanges.ts';

type IRow = Readonly<Record<string, unknown>>;
type IPredicate = (row: IRow) => boolean;

function equality(field: string, value: unknown): IPredicate | undefined {
  if (value instanceof Date) {
    const timestamp = value.getTime();
    return row => {
      const actual = row[field];
      return actual instanceof Date && actual.getTime() === timestamp;
    };
  }
  if (
    value !== null &&
    !['string', 'boolean', 'number', 'bigint'].includes(typeof value)
  ) {
    return;
  }
  return row => row[field] === value;
}

/** A single unsupported term widens the entire read, including nested OR/NOT. */
function predicate(filter: unknown, field?: string): IPredicate | undefined {
  if (filter === null || typeof filter !== 'object') {
    return field === undefined ? undefined : equality(field, filter);
  }
  const terms: IPredicate[] = [];
  for (const name of Object.keys(filter)) {
    const value: unknown = Reflect.get(filter, name);
    if (name === 'OR' || name === 'AND') {
      if (!Array.isArray(value) || !value.length) return;
      const branches: IPredicate[] = [];
      for (const branch of value) {
        const test = predicate(branch, field);
        if (!test) return;
        branches.push(test);
      }
      terms.push(
        name === 'OR'
          ? row => branches.some(test => test(row))
          : row => branches.every(test => test(row)),
      );
    } else if (name === 'NOT') {
      const test = predicate(value, field);
      if (!test) return;
      terms.push(row => !test(row));
    } else {
      const test =
        field === undefined
          ? predicate(value, name)
          : name === 'eq'
            ? equality(field, value)
            : undefined;
      if (!test) return;
      terms.push(test);
    }
  }
  if (!terms.length) return;
  return row => terms.every(test => test(row));
}

/** One evaluation, including reads that found no rows. */
export function makePredicateDependencies() {
  const reads = new Map<string, IPredicate[]>();
  const anyRow = () => true;

  return {
    record(name: string, where: unknown, relations: ReadonlySet<string>) {
      if (relations.size) {
        reads.set(name, [anyRow]);
        for (const related of relations) reads.set(related, [anyRow]);
        return;
      }
      const tests = reads.get(name) ?? [];
      tests.push(predicate(where) ?? anyRow);
      reads.set(name, tests);
    },
    matches(changes: IRowChanges): boolean {
      for (const [name, tests] of reads) {
        const rows = changes.get(name);
        if (
          rows?.some(({ before, after }) =>
            tests.some(
              test => (before && test(before)) || (after && test(after)),
            ),
          )
        ) {
          return true;
        }
      }
      return false;
    },
    tracks(name: string) {
      return reads.has(name);
    },
  };
}

export type IPredicateDependencies = ReturnType<
  typeof makePredicateDependencies
>;
