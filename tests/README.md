# Tests

Install workspace dependencies and Chrome or Chromium before running the tests.
pnpm provisions the pinned Bun runtime for project commands. To select a
specific Chromium executable, set `BUN_CHROME_PATH`. Run from the workspace root:

```sh
pnpm nx run zerospin:test
```

Nx builds the required libraries and typechecks the tests in `tsconfig.tests.json`.
The full command runs the Node and workerd Vitest projects, List System's
tagged Storybook stories, the Aggregate host check and the two-tab standalone
sync check. Bun.WebView drives headless Chromium. A failed check fails the full run.

CI also runs `pnpm nx run zerospin:test-storybooks --parallel=2`. Nx builds every
project with a `build-storybook` task. The [interaction suite](storybooks.spec.mjs)
opens each Devtools and Studio story tagged `play-fn` in a fresh Chromium view.
GitHub serves the static files on the runner’s loopback interface. Locally,
stop the Devtools development server first so its Portless address is free.
List System runs its tagged stories separately in the full test command.

| Owner                                                              | Runtime coverage                                                                                                                                                                                   |
| ------------------------------------------------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| [Shopping](../examples/shopping/tests/)                            | Fourteen harness scenarios: cart/Product behavior, checkout/redemption, expiry, cancellation before delivery, capacity, payment uncertainty/decline, exact decision binding and reservation reuse. |
| [Tic-Tac-Toe](../examples/tic-tac-toe/tests/computer-move.spec.ts) | Computer move success and chooser failure.                                                                                                                                                         |
| [List System](../examples/list-system/src/ListSystem.stories.tsx)  | The `Add and reopen` story verifies that a list item is visible after reopening a standalone session.                                                                                              |
| [Core](../packages/core/tests/receipt-delivery.spec.ts)            | Service receipt delivery success and failure, using test declarations in `fixtures/receipts/`.                                                                                                     |
| [Browser](../packages/browser/tests/browser/)                      | Bun.WebView exercises Aggregate command retention and two-tab sync with a real SharedWorker, IndexedDB and wa-sqlite.                                                                              |
| [System Worker](../packages/system-worker/tests/)                  | Real Durable Object admission, execution, retained history, projections, sockets, Agent deadlines and durable retry; direct `cloudflare:test` and Drizzle.                                         |

Keep Node tests for an example's authored contracts in `examples/<name>/tests/`.
Use [the System harness](../docs/content/guides/test-authored-behavior.md)
when the assertion depends on resulting rows or follow-up work.
[Tic-Tac-Toe](../examples/tic-tac-toe/tests/computer-move.spec.ts) reads the board
after X plays and again after the computer plays O.
[Shopping](../examples/shopping/tests/system.spec.ts) advances `TestClock` past a
reservation's expiry and checks that checkout refuses payment without calling
the payment provider. When the behavior is reopening a standalone session and
seeing the same item, the [List System story](../examples/list-system/src/ListSystem.stories.tsx)
covers it in the browser.

Shopping's [compiler example](../examples/shopping/tests/system.typecheck.ts)
checks public harness command-result and query-row inference, including exact
command-result equality. Core's
[compiler checks](../packages/core/tests/contracts.typecheck.ts) cover accepted
contract calls and intentional misuse with explained `@ts-expect-error` assertions.
These compiler-only checks are included in the test command and never execute.

[Initial staging and inverse scenarios](../packages/core/tests/session-staging-inverses.spec.ts)
verify Aggregate and Service post-insert lifetime rejection, complete replica
rollback, allocation reuse and stored delete/move inverse restoration. Direct
inverse-helper checks establish codec/resource restoration, not browser rebase
integration or inverse-lifecycle cleanup.

These headless scenarios do not establish browser or Native host behavior.

## Choosing recovery cases

Compare the promise, event order, implementation and observable result before
cutting a test. A retained integration can replace a focused case when it proves
the same failure and side effects on that path. Keep distinct implementations,
runtime wiring and timing windows that can fail independently. Count helpers
and fixtures when judging whether the suite got smaller.

- Use a [named input table](../packages/core/tests/node-view-recovery.spec.ts#L1143)
  for identical actions and expectations. The fresh-command cases change one
  bound field at a time. Each calls `node.accept(command)`, checks the exact
  refusal and compares command rows, metadata and resources. Exercise every
  independent identity, authorization and integrity guard, including interacting
  inputs. Check that a denial prevents the forbidden write, disclosure or dispatch.
- Keep a [recovery sequence](../packages/core/tests/node-history-recovery.spec.ts#L588)
  together when a later step depends on earlier state. After a gap in
  `node.receiveCommand`, inspect durable state, reopen the same SQLite storage
  and retry. Check the selected position and the originating Session’s private
  outcome separately. Give unrelated failures their own runnable cases.

Use the smallest real environment that exercises the behavior. The
[SQLite opener](support/openTestDb.ts) closes disposable storage with the test’s
Effect Scope. Local fixtures may construct Nodes, provision storage, expose
clocks or faults and read rows. Keep command creation, actions, fault timing
and assertions in each test. Use explicit barriers for races.

## A tour: follow `sendMessage` through the lanes

Team Chatroom's `sendMessage` appears in two suites:

1. **Local staging (Node).**
   [sendMessage.spec.ts](../examples/team-chatroom/tests/sendMessage.spec.ts)
   stages `sendMessage` against `makeMockAggregateSession` with every fetch
   guarded to fail: the command writes its model rows and inverse data without
   any network, proving what a disconnected client can do.
2. **Connected execution (workerd).**
   [team-chatroom-http.workerd.spec.ts](../packages/system-worker/tests/team-chatroom-http/team-chatroom-http.workerd.spec.ts)
   runs the same contract through real Durable Objects:
   `executeSystemAggregateCommand(teamV1, { contractName: 'sendMessage', ... })`
   covers admission, execution commit and retained `outcome`, after which a
   server client reads the resulting attachment rows.

## Browser tests

Tag a standalone story with `tags: ['standalone-test']`. In its `play` function,
return `standalonePlay(async expect => { … })` and use that `expect` to assert
a user-visible result. The runner fails a tagged story that omits the callback
or finishes it without calling a matcher. Untagged stories remain available in
Storybook. See the [List System story](../examples/list-system/src/ListSystem.stories.tsx)
for the complete example.

List System's **Add and reopen** story adds “Milk” through a standalone session
backed by a SharedWorker and local SQLite. After choosing **Reopen list**, it
asserts that “Milk” is visible and the reopened list contains exactly one item.
The story and its Vitest result WebSocket use the configured
[List System origin](https://list-system.zerospin.localhost). An open List System
Storybook forwards the test browser's requests to Vitest. When Storybook is
closed, Portless serves Vitest at the same URL for the duration of the run.

```sh
pnpm nx run @zerospin/list-system-example:test:stories
```

The [Aggregate host spec](../packages/browser/tests/browser/aggregate-host.spec.mjs)
retains a command through a SharedWorker client, closes the client to release
the storage lease, and inspects the command and resource state in SQLite.
Bun.WebView opens the built fixture in a fresh Chromium profile at
[`https://tic-tac-toe.zerospin.localhost`](https://tic-tac-toe.zerospin.localhost).
It reuses Tic-Tac-Toe's Vite service when it can serve the current checkout.
Otherwise it asks Portless to start that service. The HTTPS proxy must be
available on port 443 for unattended runs.

```sh
pnpm nx run @zerospin/browser:test:browser
pnpm nx run @zerospin/browser:test:standalone-sync
```

The [Aggregate](../packages/browser/tests/aggregate-host.browser.ts) and
[Service](../packages/browser/tests/service-host.browser.ts) host action fixtures
support manual checks in a disposable browser context through the existing
`shopping:dev:app` Vite task. Their sibling worker entries run production
SharedWorker hosts against real IndexedDB. They compile with the test program;
the Node test command does not execute them. Exercise lease contention, definition refusal,
worker replacement and document reload separately. Verify that the pending
original survives each interruption under the same identity. Use fresh fixture identities and
storage, without resetting existing application databases.

For a command-table migration, build two worker artifacts for each family. Add
`migration_marker (value integer NOT NULL)` to the newer family database
declaration with a matching forward SQL step. Serve both on the same fixture
origin. Pass each build’s `connectAggregateMigrationHost` or
`connectServiceMigrationHost` to `verifyBrowserStorageUpgrade({ prepared, old,
current, inspect })`. This holds the older lease while the newer worker waits,
reopens the migrated file with the older artifact, and drops the first committed
outcome reply before reconnect. SQLite state and the captured backend protocol
are both checked.

The Node history recovery suite exercises read-only refusal of pre-cutover Aggregate and Service storage. The current connected baseline starts with an empty ledger and never assigns IDs to outstanding originals from the previous command history.

The [Aggregate public-session assertions](../packages/browser/tests/aggregate-public.browser.ts)
and [Service public-session assertions](../packages/browser/tests/service-public.browser.ts)
extend those fixtures through `makeConnectedAggregateSession` and
`makeConnectedServiceSession`. In a fresh disposable context, load both public
modules and host modules, then call `prepare` / `prepareServiceHost` with unique
identities. Prepare and run each family in its own disposable browser context so selecting the next fixture user does not clear the previous references. Keep local Vite JS/WASM asset responses available through the browser
driver while marking the context offline. Both fixtures use an unreachable
`.invalid` backend origin; SharedWorker fetches can still reach local assets
despite the offline navigator state.
Run Aggregate's `verifyAggregatePublicBootstrap`,
`verifyAggregatePublicReplacement` and `verifyAggregatePublicDefinitionRefusal`,
then Service's `runServicePublicBrowserTests` and
`runServicePublicDefinitionRefusal`, passing each preparation and its sibling
host-worker URL. The public assertions dispose their sessions. These exports
compile with the test program. To exercise them on demand, open the fixture
with Bun.WebView and call the exported checks inside the page. Check both the returned
staging result and what the replacement session can read after reconnect.

For the journal-only interruption window, use the existing Aggregate worker URL
with `hold-staged&finalize` query flags. Call `prepareAggregateJournalReload` after
preparing a fresh Aggregate fixture: it stages through the public session and
proves a persisted journal original exists while Node `pushIndex` is zero. Keep
the returned preparation and original in the browser driver, then abruptly reload
the document without disposing its session. Re-import the modules and call
`verifyAggregateJournalReload` with the same worker URL and saved result. The
fixture removes its exact test-owned gate, recovers the original coordinates,
unpauses delivery and checks Node identity and a retained canonical outcome.
CacheStorage holds only that test gate; commands remain in their normal journal
and Node storage. Both documents must have no HTTP service-worker controller.
The fixture keeps the compiled runtime hash unchanged; consumer adoption must
separately verify a real old-to-new executable update with pending retained work.

Pass a file to filter the Vitest run:

```sh
pnpm nx run zerospin:test -- --project node examples/shopping/tests/system.spec.ts
```

Arguments after `--` select a focused Vitest run. Nx still typechecks the
complete test program. Use the individual commands above for browser tests.

Keep application behavior tests with their app and framework tests with their
owning package, outside production `src` directories. Node Effect tests use explicit `describe` blocks and `it.effect` from
`@effect/vitest`, which supplies each test's Scope and `TestClock`. Workers tests
use Vitest with the Cloudflare plugin, real production classes and SQLite
Durable Object bindings. Use `runInDurableObject` for inline Drizzle inspection,
`runDurableObjectAlarm` for alarms and the stock eviction/reset APIs for lifecycle
scenarios. Follow the [System Worker guide](../packages/system-worker/tests/README.md)
for isolate ownership and shared declarations. Keep query selections, command
inputs and expected outcomes visible at the call site.

Error-package tests verify schema-backed framework error construction, public
codecs, typed diagnostic narrowing, and scoped error preservation. Browser-package
tests verify provider deadlines, pending-call lifetime, backend timeout and
connection attribution, and typed worker-RPC error round trips. Run these focused
scenarios with `pnpm nx run zerospin:test -- packages/error/tests packages/browser/tests`.

The Node and Workers checks require no dev server, browser session or sign-in. Workers tests
exercise admission, execution commit, dispatch acknowledgement, retained
`outcome` and reconstruction separately. They use the real Durable Object
runtime and native WebSockets; they do not establish browser IndexedDB,
SharedWorker sharing or authenticated deployment behavior.

Run only System Worker verifications:

```sh
pnpm nx run zerospin:test -- packages/system-worker/tests
```

Run a single Workers file with `--project 'workerd/*'` and its path. File filters
still compile the complete test program.
