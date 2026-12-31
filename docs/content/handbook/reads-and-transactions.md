---
title: Reads and transactions
description: Trace a read to its SQLite owner and see which changes can become visible to observers.
order: 16
---

## Choose the view that answers the question

A player sees the move they just made. An administrator reads the game and
sees an empty square. Both reads can be correct.

| Question                              | Read from                             | What the answer includes                                                                                               |
| ------------------------------------- | ------------------------------------- | ---------------------------------------------------------------------------------------------------------------------- |
| What should this player see now?      | The Actor session's local database    | Selected rows after applying outstanding optimistic commands                                                           |
| What has this release committed?      | A trusted release’s `queries` methods | The addressed VersionRepo's materialized rows, which can lag finalized commands                                        |
| Can this Actor still use the session? | The Actor's `authorize` check         | The access decision, with any named Aggregate API reads evaluated through the provider position captured for each call |

A missing row in the player's view can mean the Actor did not select it.
An administrative read bypasses that projection and requires the System's
administrative capability. Keep that capability in trusted code. For a
narrower server read, expose a [release API method](/reference/sdk#release-api-reads).

## Follow a committed read

1. `makeSystemApi` binds the exact release and, for an Aggregate, its ID.
   The caller selects a named `queries` method from that release.
2. Executing the Effect opens one HTTP batch. `GatewayApi.getAggregateApi`
   or `GatewayApi.getServiceApi` checks the Instance secret and selects
   the corresponding VersionRepo. The capability exposes only declared reads.
3. `AggregateVersionRepo.readReleaseApi` or `ServiceVersionRepo.readReleaseApi`
   decodes the method input and runs the authored read against the release’s
   models in a synchronous transaction. The caller receives the authored
   `IResult` directly, without a `result` wrapper or command `finalizedAt`.
   A broken connection fails the Effect.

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
   for this work. A nested `makeTx` is rejected. `rehearse` deliberately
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
