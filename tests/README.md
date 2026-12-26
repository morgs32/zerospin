# Tests

Install workspace dependencies and Chrome or Chromium before running the tests.
pnpm provisions the pinned Bun runtime for project commands. To select a
specific Chromium executable, set `BUN_CHROME_PATH`. Run from the workspace root:

```sh
pnpm nx run zerospin:test
```

Nx builds the required libraries and typechecks the tests in `tsconfig.tests.json`.
The full command runs Vitest in Node, jsdom and Workerd, then the SharedWorker
host checks and two-tab Standalone sync. Bun.WebView drives headless Chromium.
A failed check fails the full run.

## Test one package or example

```sh
pnpm nx test @zerospin/core
pnpm nx test shopping
pnpm nx test @zerospin/system-worker -- --project workerd/service-publication
```

Nx infers a test command from the first `*.spec.ts`, `*.spec.tsx` or `*.spec.mjs` under
an owner's `src/` or `tests/` and removes it when the last spec goes away.
The Bun.WebView specs under `tests/browser/` stay in the separate browser suite.
Put single-method specs beside the method. Keep behavior suites in the
owner's `tests/` directory. No package script or Vitest config is needed.

The command builds dependencies, typechecks that owner's tests and runs
its Vitest suites. Additional filters narrow the selection. The shared
[root configuration](../vitest.config.mts) selects Node, Shopping's jsdom
environment and the isolated workerd variants. Workerd fixtures still need
their runtime declarations. Keep compile-only assertions under `tests/`
in files such as `contracts.typecheck.ts`.

Use `pnpm nx run zerospin:test` for a single full workspace run.
With `pnpm nx run-many -t test` each owner runs its own Vitest suites and
the root runs workspace script tests, workspace typing and browser checks.

One Linux runner schedules the full checks graph. Nx runs `zerospin:test-types`
once alongside lint, typechecks, builds and `@zerospin/list-system-example:package:ios`.
The docs build waits for `docs:ts` because Next.js clears `.next/types`
during the build and `next typegen` writes route types there.
Trusted runs use the Nx Cloud cache. After Nx completes, the runner
checks the generated or restored archive with
`unzip -t examples/list-system/dist/zerospin-system.zip`. The independent macOS
job [generates its Swift resources](../packages/native/README.md#generate-swift-resources-from-a-clean-checkout)
from the same revision, then builds SwiftPM, both simulator apps and the
Tic-Tac-Toe UI tests.

Six runners split Vitest by project and file with
`pnpm nx run zerospin:ci-vitest -- --shard=1/6` through `--shard=6/6`.
Each runner executes Vitest locally on every attempt.
Nx can reuse the library builds. Only the head of a main push uses the
read-write environment. Trusted PRs use read-only access. Forks and earlier
revisions in a push run without Nx Cloud. The browser job runs
`pnpm nx run zerospin:test:browser` for SharedWorker checks and Standalone sync.

| Owner                                                   | Runtime coverage                                                                                                                                           |
| ------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------- |
| [Shopping](../examples/shopping/tests/)                 | Cart and Product behavior, reservation ownership, capacity, expiry, cancellation, checkout, payment evidence and redemption.                               |
| [Tic-Tac-Toe](../examples/tic-tac-toe/tests/)           | Guest credentials, game rules, computer moves and connected Session guarantees in Chromium.                                                                |
| [Core](../packages/core/tests/receipt-delivery.spec.ts) | Service receipt delivery success and failure, using test declarations in `fixtures/receipts/`.                                                             |
| [Browser](../packages/browser/tests/browser/)           | SharedWorker fixtures, Team Chatroom with workerd and two-tab Standalone sync.                                                                             |
| [System Worker](../packages/system-worker/tests/)       | Real Durable Object admission, execution, retained history, projections, sockets, Agent deadlines and durable retry; direct `cloudflare:test` and Drizzle. |

Keep Node tests for an example's authored contracts in `examples/<name>/tests/`.
Use [the System harness](../docs/content/guides/test-authored-behavior.md)
when the assertion depends on resulting rows or follow-up work.
[Tic-Tac-Toe](../examples/tic-tac-toe/tests/computer-move.spec.ts) reads the board
after X plays and again after the computer plays O.
[Shopping](../examples/shopping/tests/system.spec.ts) uses `TestClock` to verify
that a reservation is held one millisecond before expiry and released exactly
at expiry. Checkout then refuses payment without calling the provider.

Shopping's [compiler example](../examples/shopping/tests/system.typecheck.ts)
checks public harness command-result and query-row inference, including exact
command-result equality. Core's
[compiler checks](../packages/core/tests/contracts.typecheck.ts) cover accepted
contract calls and intentional misuse with explained `@ts-expect-error` assertions.
These compiler-only checks are included in the test command and never execute.

[Session staging](../packages/core/tests/session-staging-inverses.spec.ts)
checks Aggregate rollback and decodes the stored move and delete inverses.
For Service, `installServiceNodeView` restores both inverses when a delta
removes the destination folder. Replay keeps the predicted move even when
the destination is no longer visible.
The next delivery covers the command and clears the stored inverses.

## Verify Vitest coverage across runners

Use the exact revision shown by **Check revision** (the merge commit for a PR).
With dependencies installed, build the test prerequisites and compare discovery
from each Nx owner plus root scripts with unsharded Vitest discovery.

```sh
pnpm nx run zerospin:test-types
node scripts/verify-vitest.mjs owners
```

Use a current GitHub CLI to compare each completed attempt with the same
discovery. If every pair is missing, check that `gh run view --log` includes
the reusable workflow’s Vitest jobs. Version 2.36.0 omitted them in testing.
Supply the workflow run ID and attempt number.

```sh
run=123456789
attempt=1
gh run view "$run" --attempt "$attempt" --log |
  node scripts/verify-vitest.mjs "$(git rev-parse HEAD)/$run/$attempt"
```

Set `ZEROSPIN_VITEST_RUN` to the same `commit/run/attempt` value on all
execution units. The reporter records the Vitest project and repository-relative
path when a module passes or fails. The comparison rejects missing, unexpected
and repeated pairs, including variants sharing a file. It checks execution
separately from test success. Check the job results and Nx cache summaries too.

For local comparisons, use a fresh identifier for each run. Nx includes it
in the local test cache key so that only library builds can replay across runs.

```sh
logs=$(mktemp -d)
run=$(uuidgen)
ZEROSPIN_VITEST_RUN=$run pnpm nx run zerospin:test --outputStyle=stream > "$logs/workspace.log"
node scripts/verify-vitest.mjs "$run" < "$logs/workspace.log"
run=$(uuidgen)
ZEROSPIN_VITEST_RUN=$run pnpm nx run-many -t test --outputStyle=stream > "$logs/owners.log"
node scripts/verify-vitest.mjs "$run" < "$logs/owners.log"
```

## Refresh Vitest shard timings

The `ci-vitest` [sequencer](../scripts/vitest-partition.mts) starts with Vitest's discovered project
and file pairs. It assigns the longest pair to the lightest shard first.
Ties use project name, repository-relative path and then shard index. Each
workerd variant has its own weight. New files use the 90th percentile of
known durations among the discovered pairs. Without any measurements all
pairs have equal weight. Removed files have no effect.

After Required CI, **Report Vitest balance** reads the shard logs for each
revision in the same workflow attempt. It warns when the slowest elapsed
time exceeds 120% of the arithmetic mean. The warning lists all durations
and the refresh command. Incomplete measurements produce no warning.
Neither this report nor elapsed time gates CI or publication.

Refresh [the timing file](../scripts/vitest-timings.json) from a successful
complete GitHub Actions attempt on the checked-out revision. Use the commit
shown by **Check revision** for a PR merge. Supply the run ID and attempt as
[above](#verify-vitest-coverage-across-runners).

```sh
gh run view "$run" --attempt "$attempt" --log |
  node scripts/vitest-shards.mjs "$(git rev-parse HEAD)/$run/$attempt"
```

The command verifies every pair against unsharded discovery before replacing
the file. Commit the regenerated weights with their source run identifier.
Durations are milliseconds. The workerd clock starts before fixture bundling
and includes Miniflare startup, imports, transforms and tests. Node and jsdom
use Vitest's tracked preparation, environment, setup, collection and test
times. Transform waits are included during setup and collection. Process
spawn and teardown costs can fall outside these measurements.

Each `vitest-shard` record reports elapsed Vitest process time through the end
of the test run, including shared startup through discovery (`startupMs`).
It excludes Nx preparation and final process shutdown. Modules can overlap,
so their individual durations do not sum to the shard's elapsed time.

## Choosing recovery cases

Compare the promise, event order, implementation and observable result before
cutting a test. A retained integration can replace a focused case when it proves
the same failure and side effects on that path. Keep distinct implementations,
runtime wiring and timing windows that can fail independently. Count helpers
and fixtures when judging whether the suite got smaller.

- Use a [named input table](../packages/core/tests/node-view-recovery.spec.ts#L1319)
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

Follow Team Chatroom’s `sendMessage@2` from local prediction to recovery.

1. **Local staging (Node).**
   [sendMessage.spec.ts](../examples/team-chatroom/tests/sendMessage.spec.ts)
   calls `stageAggregateSessionCommand` on a mock Aggregate Session. Only the
   local SQLite WASM file can load. The sender comes from the local identity. Retrying
   leaves one message and two pending attachments. Conflicting retries leave
   the message, attachments and command rows unchanged.
2. **Connected execution (workerd).**
   [team-chatroom-http.workerd.spec.ts](../packages/system-worker/tests/team-chatroom-http/team-chatroom-http.workerd.spec.ts)
   calls the member’s `sendMessage` through the trusted API and checks the
   returned `outcome`. The Team’s `welcomeAttachments` query reports one ready
   copy and one failed copy. The member can download the ready copy. A failed
   copy or the wrong Team or member gets a 404 with no body.

3. **Actor identity and recovery (workerd).**
   [The identity suite](../packages/system-worker/tests/team-chatroom-identity/team-chatroom-identity.workerd.spec.ts)
   compares the two Sessions, direct Actors and System on Red. Each reader
   sees both senders and each producer keeps its own outcome.
   [The recovery test](../packages/system-worker/tests/team-chatroom-identity/team-chatroom-recovery.workerd.spec.ts)
   interrupts execution before commit, retries after commit and replays a
   historical sender while current access is denied.
4. **Continuous delivery (Chromium and workerd).**
   [The Team browser test](../packages/browser/tests/browser/team-chatroom-workerd.spec.mjs)
   stages Bob’s message offline in SQLite. Alice takes the same ID while Bob’s
   push is paused. The Gateway expires Bob’s first attempt. His SharedWorker
   renews and retries the original position. Only Bob gets the conflict.
   The test needs the [Team API route](https://api.team-chatroom.zerospin.localhost)
   free for its isolated Portless fixture. Run the browser target from the root.

```sh
pnpm nx run @zerospin/browser:test:browser
```

## Browser tests

The [connected Session groups](../examples/tic-tac-toe/tests/browser/)
check that Aggregate and Service Sessions keep journal originals until
installation, even across a SharedWorker restart. A separate two-tab check
verifies that only the delayed tab recaptures after overflow and a later gap.
Bun.WebView opens the built fixture in a fresh Chromium profile at
[`https://tic-tac-toe.zerospin.localhost`](https://tic-tac-toe.zerospin.localhost).
It reuses Tic-Tac-Toe's Vite service when it can serve the current checkout.
Otherwise it asks Portless to start that service. The HTTPS proxy must be
available on port 443 for unattended runs.

Run the full suite from the repository root, including Team Chatroom workerd
and Standalone sync.

```sh
pnpm exec nx run zerospin:test:browser
```

To run one group from the root, build the browser library and fixture,
then pass the spec path to Bun. Repeat the builds after changing the driver
or its dependencies.

```sh
pnpm exec nx run @zerospin/browser:lib
pnpm --dir packages/browser exec vite build --config tests/browser/vite.config.ts
bun test ./examples/tic-tac-toe/tests/browser/command-installation.spec.mjs
```

Choose any `*.spec.mjs` in the [browser directory](../examples/tic-tac-toe/tests/browser/).
Run groups one at a time because they use the same Portless route.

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

Keep application behavior tests with their app. Put framework tests in a
runnable example that owns the scenario, with its fixture and fault controls.
New headless examples can cover technical guarantees without a UI. The public
SDK harness stays in its package; apps may use it to exercise their own rules.

Node Effect tests use explicit `describe` blocks and `it.effect` from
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
scenarios with `pnpm nx run zerospin:test -- examples/error-contracts/tests packages/browser/tests`.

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
