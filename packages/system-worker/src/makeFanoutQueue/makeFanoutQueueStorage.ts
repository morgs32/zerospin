import type { IDb, ITx } from '@zerospin/core/drizzle/types';
import { makeZerospinError, prettyUnknownFailure } from '@zerospin/error';
import { and, asc, eq, getTableColumns, lt, sql, type SQL } from 'drizzle-orm';
import type { AnySQLiteColumn, SQLiteTable } from 'drizzle-orm/sqlite-core';
import * as Effect from 'effect/Effect';
import { mapValues } from 'es-toolkit';

import type { IFanoutEnrollmentError } from './makeFanoutQueue.js';

export type IFanoutSubscriberTable = SQLiteTable;
export type IFanoutIdentityColumns = Readonly<
  Record<string, AnySQLiteColumn<{ data: string | number; notNull: true }>>
>;
export type IFanoutIdentity<COLUMNS extends IFanoutIdentityColumns> = {
  readonly [FIELD in keyof COLUMNS]: COLUMNS[FIELD]['_']['data'];
};
export type IFanoutSubscriber<
  IDENTITY = Readonly<Record<string, string | number>>,
> = {
  identity: IDENTITY;
  currentIndex: number;
};

/** The subscriber store owns durable identity, enrollment and confirmed progress. */
export const makeFanoutQueueStorage = <
  TABLE extends IFanoutSubscriberTable,
  COLUMNS extends IFanoutIdentityColumns,
>(props: {
  db: IDb;
  subscriberTable: TABLE;
  subscriberIdentityColumns: COLUMNS;
  subscriberIndexColumn: AnySQLiteColumn<{ data: number | null }>;
  subscriberPrefixColumn?: AnySQLiteColumn<{ data: number; notNull: true }>;
  availableSubscriberIdentities?: readonly IFanoutIdentity<COLUMNS>[];
  acknowledge?(
    tx: ITx,
    identity: IFanoutIdentity<COLUMNS>,
    deliveredThrough: number,
  ): void;
  subscribersWhere?: readonly (SQL | undefined)[];
}) => {
  const acknowledgeDelivery = props.acknowledge?.bind(props);
  const {
    db,
    subscriberTable,
    subscriberIdentityColumns,
    subscriberIndexColumn,
    subscriberPrefixColumn,
    availableSubscriberIdentities,
    subscribersWhere,
  } = props;
  const tableColumns = getTableColumns(subscriberTable);
  const identityColumns = Object.values(subscriberIdentityColumns);
  if (
    identityColumns.length === 0 ||
    Object.values(
      mapValues(
        subscriberIdentityColumns,
        (column, field) =>
          tableColumns[String(field)] === column &&
          column.name !== subscriberIndexColumn.name,
      ),
    ).some(valid => !valid)
  ) {
    throw makeZerospinError({
      code: 'fanout-subscriber-identity-columns-invalid',
      message:
        'Fanout identity columns must name distinct subscriber table fields',
    });
  }
  const indexField = Object.values(
    mapValues(tableColumns, (column, field) =>
      column === subscriberIndexColumn ? field : undefined,
    ),
  ).find(field => field !== undefined);
  if (indexField === undefined) {
    throw makeZerospinError({
      code: 'fanout-subscriber-index-column-invalid',
      message: 'Fanout subscriber cursor must belong to its subscriber table',
    });
  }
  const currentIndex = sql<number>`coalesce(${subscriberIndexColumn}, 0)`;
  const deliveryIndex =
    subscriberPrefixColumn === undefined
      ? currentIndex
      : sql<number>`max(${currentIndex}, ${subscriberPrefixColumn})`;
  const matchesIdentity = (identity: IFanoutIdentity<COLUMNS>) =>
    and(
      ...Object.values(
        mapValues(subscriberIdentityColumns, (column, field) =>
          eq(column, identity[field]),
        ),
      ),
    );
  // One JSON parameter keeps large membership and exclusion sets within SQLite limits.
  const matchesIdentitySet = (identities: Iterable<IFanoutIdentity<COLUMNS>>) =>
    sql`exists (select 1 from json_each(${JSON.stringify([...identities])}) as subscriber_identity where ${and(
      ...Object.values(
        mapValues(
          subscriberIdentityColumns,
          (column, field) =>
            sql`${column} = json_extract(subscriber_identity.value, ${`$.${JSON.stringify(field)}`})`,
        ),
      ),
    )})`;
  const eligible = (
    tip: number,
    excluded: ReadonlySet<IFanoutIdentity<COLUMNS>>,
    limit: number,
  ): IFanoutSubscriber<IFanoutIdentity<COLUMNS>>[] =>
    db
      .select({
        identity: subscriberIdentityColumns,
        currentIndex: deliveryIndex,
      })
      .from(subscriberTable as never)
      .where(
        and(
          ...(subscribersWhere ?? []),
          availableSubscriberIdentities === undefined
            ? undefined
            : matchesIdentitySet(availableSubscriberIdentities),
          lt(deliveryIndex, tip),
          excluded.size === 0
            ? undefined
            : sql`not ${matchesIdentitySet(excluded)}`,
        ),
      )
      .orderBy(
        asc(deliveryIndex),
        ...identityColumns.map(column => asc(column)),
      )
      .limit(limit)
      .all();
  const acknowledge = (identity: IFanoutIdentity<COLUMNS>, index: number) =>
    Effect.sync(() => {
      db.transaction(tx => {
        tx.update(subscriberTable as never)
          .set({ [indexField]: sql`max(${currentIndex}, ${index})` } as never)
          .where(matchesIdentity(identity))
          .run();
        acknowledgeDelivery?.(tx, identity, index);
      });
    });
  const enroll = (
    identity: IFanoutIdentity<COLUMNS>,
    index: number,
  ): Effect.Effect<void, IFanoutEnrollmentError> =>
    Effect.gen(function* () {
      if (subscriberPrefixColumn !== undefined) {
        return yield* makeZerospinError({
          code: 'fanout-subscriber-enroll-failed',
          message: 'This fanout enrolls subscribers through its owner',
        });
      }
      yield* Effect.try({
        try: () =>
          db.transaction(tx => {
            tx.insert(subscriberTable as never)
              .values({ ...identity, [indexField]: index } as never)
              .onConflictDoUpdate({
                target: identityColumns,
                set: { [indexField]: sql`max(${currentIndex}, ${index})` },
              })
              .run();
            acknowledgeDelivery?.(tx, identity, index);
          }),
        catch: cause =>
          makeZerospinError({
            code: 'fanout-subscriber-enroll-failed',
            message: `Failed to enroll fanout subscriber ${JSON.stringify(identity)}`,
            cause: prettyUnknownFailure(cause),
          }),
      });
    });
  return { eligible, acknowledge, enroll };
};
