import type { IRowChanges } from '../../drizzle/rowChanges.ts';

type IRow = Readonly<Record<string, unknown>>;
// SQLite preserves unknown (NULL) through NOT. Only true matches a WHERE.
type IPredicate = (row: IRow) => boolean | null;

function equality(field: string, value: unknown): IPredicate | undefined {
  if (value === null) return () => null;
  if (value instanceof Date) {
    const timestamp = value.getTime();
    return row => {
      const actual = row[field];
      if (actual === null) return null;
      return actual instanceof Date && actual.getTime() === timestamp;
    };
  }
  if (!['string', 'boolean', 'number', 'bigint'].includes(typeof value)) {
    return;
  }
  return row => (row[field] === null ? null : row[field] === value);
}

function combine(operator: 'AND' | 'OR', terms: IPredicate[]): IPredicate {
  // True decides OR and false decides AND, even alongside an unknown term.
  const decisive = operator === 'OR';
  return row => {
    let result: boolean | null = !decisive;
    for (const test of terms) {
      const value = test(row);
      if (value === decisive) return decisive;
      if (value === null) result = null;
    }
    return result;
  };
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
      terms.push(combine(name, branches));
    } else if (name === 'NOT') {
      const test = predicate(value, field);
      if (!test) return;
      terms.push(row => {
        const result = test(row);
        return result === null ? null : !result;
      });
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
  return combine('AND', terms);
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
