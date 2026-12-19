---
title: Reads and transactions
description: Trace a read to its SQLite owner and see which changes can become visible to observers.
order: 16
---

## Choose the view that answers the question

A player sees the move they just made. An administrator reads the game and
sees an empty square. Both reads can be correct.

| Question                              | Read from                                                  | What the answer includes                                                                                               |
| ------------------------------------- | ---------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------- |
| What should this player see now?      | The Actor session's local database                         | Selected rows after applying outstanding optimistic commands                                                           |
| What has this release committed?      | `SystemApi.executeAggregateQuery` or `executeServiceQuery` | The addressed VersionRepo's materialized rows, which can lag finalized commands                                        |
| Can this Actor still use the session? | The Actor's `sessionAccess` check                          | The access decision, with any named Aggregate API reads evaluated through the provider position captured for each call |

A missing row in the player's view can mean the Actor did not select it.
An administrative read bypasses that projection and requires the System's
administrative capability. Keep that capability in trusted code. For a
narrower server read, expose a [release API method](/reference/sdk#release-api-reads).

## Follow a committed read

1. The caller builds a selection with `db.findFirst` or `db.findMany`.
   `makeSystemApi` calls `prepareReadQuery` and keeps the local result mapper.
   The request describes the model, mode, options and all referenced models,
   including relations. It carries no caller-supplied SQL.
2. Executing the method Effect opens a fresh HTTP batch. `getApi` selects
   `GatewayApi.getSystemApi`, which checks the secret and binds the System
   identity. The caller supplies the owner name and release version, plus
   the Aggregate ID for an instance. The request cannot redirect the read
   to a different System.
3. `SystemApi` decodes the request and resolves the executable release.
   `AggregateVersionRepo.executeAggregateQuery` or
   `ServiceVersionRepo.executeServiceQuery` takes the execution permit.
   `compileReadQuery` checks the declared models against the release, walks
   relations and compiles against its own tables. A missing, extra or
   incompatible model fails the read.
4. The Repo returns positional rows, the compiler version and the nested
   column layout. The SDK compares both pieces of layout evidence before
   mapping rows back to values. This prevents a column reorder from silently
   putting a valid value in the wrong field. The RPC scope disposes the batch
   on success, failure or interruption.

Running a read does not drive replay. A caller that needs a finalized provider
read for access control must use the [named Aggregate API binding](/handbook/actors-and-authorization#read-membership-from-another-aggregate).
See the [typed query example](/reference/sdk#administrative-owner-reads).

## What commits together

A model table stores the row's ID, timestamps and declared attributes.
At a resource boundary, the table's codec restores the model name and version.
An incoming resource must match that identity before a write. A table query
selects stored columns, while snapshots and inverse operations use complete
resource identities.

`makeTx` runs a named Effect inside one synchronous database transaction.
For a move, the board change and its materialization progress must become
visible together. Advancing progress alone would skip the move on retry.

1. SQLite begins the transaction. `fenceTransaction` limits the handle and
   its builders to the callback. `runSynchronousExit` runs with the caller's
   services. Suspension closes the handle and interrupts the work, so a later
   resumption cannot write after the transaction ends.
2. `withSavepoint` lets a program undo its changes while the enclosing
   transaction records a refusal. Use the enclosing transaction's handle
   for this work. A nested `makeTx` is rejected. `rehearseResult` deliberately
   rolls back even a successful evaluation.
3. On failure, the transaction rolls back before the caller receives the
   Effect's full failure cause. A SQL failure is reported separately.
   A successful outer commit makes the changes observable. An observer
   exception cannot undo that commit.

## Why a live query runs again

A live query records the reads that actually ran, including a search that
found no row. If the query looked for game 7, inserting game 7 must wake it.
A row can also **leave** a selection, so `makePredicateDependencies` tests
both the before and after values. For a relation or an unsupported predicate
it watches the participating tables more broadly.

Browser and Native SQLite collect changes through the outer transaction.
Durable SQLite can publish them from `makeTx` after commit. Rollback exposes
no provisional changes. During Node reconciliation the browser compares the
previous visible view with the final view after replay. Confirmation of an
unchanged optimistic move needs no second render.

See [querying local data](/guides/query-data#let-committed-data-drive-the-ui)
for the React workflow.
