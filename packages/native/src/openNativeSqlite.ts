import { observeSqliteTables } from '@zerospin/core/drizzle/observeSqliteTables';
import type { ISqliteClient } from '@zerospin/core/drizzle/types';
import * as Schema from 'effect/Schema';
import { mapValues } from 'es-toolkit';

declare const __zerospinSQLite: (request: Record<string, unknown>) => unknown;

/** Bind the shared SQLite driver to the native host's synchronous C API. */
export function nativeSqliteExists(name: string): boolean {
  return Schema.decodeUnknownSync(Schema.Boolean)(
    __zerospinSQLite({ method: 'exists', name }),
  );
}

export function openNativeSqlite(
  name: string,
  options?: { readOnly?: boolean },
): ISqliteClient {
  const db = Schema.decodeUnknownSync(Schema.Number)(
    __zerospinSQLite({
      method: 'open',
      name,
      readOnly: options?.readOnly ?? false,
    }),
  );
  const call = (
    method: string,
    id: number,
    props: Record<string, unknown> = {},
  ) => __zerospinSQLite({ method, id, ...props });

  /*
   * Swift returns null while a transaction is open. Keep pending observations
   * until SQLite settles it. An empty record means no committed table changes.
   */
  const committedWrites = Schema.decodeUnknownSync(
    Schema.NullOr(Schema.Record(Schema.String, Schema.Number)),
  );
  const { recordRead, ...observation } = observeSqliteTables(add => {
    const writes = committedWrites(call('flush', db));
    if (writes === null) return false;
    mapValues(writes, add);
    return true;
  });
  const recordReadTables = (tables: readonly string[]) => {
    for (const name of tables) recordRead(name);
  };
  const tableResult = Schema.decodeUnknownSync(
    Schema.Struct({ tables: Schema.Array(Schema.String) }),
  );
  return {
    ...observation,
    db,
    sqlite3: {
      exec: (id, sql) => {
        const result = tableResult(call('exec', id, { sql }));
        recordReadTables(result.tables);
      },
      statements: (id, sql) => {
        const result = Schema.decodeUnknownSync(
          Schema.Struct({
            id: Schema.Number,
            tables: Schema.Array(Schema.String),
          }),
        )(call('prepare', id, { sql }));
        recordReadTables(result.tables);
        return [result.id];
      },
      bind_collection: (id, parameters) =>
        call('bind', id, {
          parameters: parameters.map(value =>
            value instanceof Uint8Array
              ? { bytes: [...value] }
              : typeof value === 'bigint'
                ? { integer: value.toString() }
                : value,
          ),
        }),
      step: id => {
        const result = Schema.decodeUnknownSync(
          Schema.Struct({
            code: Schema.Number,
            tables: Schema.Array(Schema.String),
          }),
        )(call('step', id));
        recordReadTables(result.tables);
        return result.code;
      },
      row: id =>
        Schema.decodeUnknownSync(Schema.Array(Schema.Unknown))(
          call('row', id),
        ).map(value => {
          const bytes = Schema.decodeUnknownOption(
            Schema.Struct({ bytes: Schema.Array(Schema.Number) }),
          )(value);
          if (bytes._tag === 'Some') return new Uint8Array(bytes.value.bytes);
          const integer = Schema.decodeUnknownOption(
            Schema.Struct({ integer: Schema.String }),
          )(value);
          return integer._tag === 'Some'
            ? BigInt(integer.value.integer)
            : value;
        }),
      column_names: id => [
        ...Schema.decodeUnknownSync(Schema.Array(Schema.String))(
          call('columns', id),
        ),
      ],
      finalize: id =>
        Schema.decodeUnknownSync(Schema.Number)(call('finalize', id)),
      changes: id =>
        Schema.decodeUnknownSync(Schema.Number)(call('changes', id)),
      close: id => call('close', id),
    },
  };
}
