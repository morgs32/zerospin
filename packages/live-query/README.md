# Live queries

`makeLiveQuery({ client, read })` captures a synchronous read callback and owns its result store.
The returned `subscribe()` installs a committed-table listener before the catch-up
read. Its idempotent cleanup removes that listener when the final subscriber leaves.
No listener is acquired while the query store is constructed during React render.

React’s scoped `findFirst`, `findFirstOrThrow` and `findMany` Effects record equality
predicates when executed, even on a miss. Each commit checks both the preceding
and new row against those predicates. Ranges and relation reads watch their
participating models. Untracked SQL reads and writes use table notifications.

Browser and native SQLite drivers collect table reads through `SQLITE_READ`
authorizer callbacks during statement preparation and automatic repreparation.
This includes joins, subqueries, raw predicates and the underlying tables of
views, even when a query returns no rows. Each successful read replaces the
dependency set; a query that reads no tables does not rerun on table changes.
Only committed changes to a dependency refresh the query. Changes rolled back
to a savepoint are discarded before the outer commit publishes notifications.
Reentrant commits are processed after the current read and store notification
settle.

React’s `useLiveQuery` subscribes during the mounted effect lifetime and returns `{ data, updatedAt }`. Its scoped database methods return Effects. The whole authored computation runs synchronously inside table capture. A changed key reruns it with the new value, including null. Immutable keys are compared by value.

The hook throws an initial failure during render. On a failed reread the store records the original value, detaches the subscription and notifies React. The hook throws that value on its next render. A sibling query retains its subscription. DevTools diagnostic readers can opt into retrying after a later commit.
