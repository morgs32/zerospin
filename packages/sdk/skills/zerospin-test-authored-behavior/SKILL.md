---
name: zerospin-test-authored-behavior
description: >-
  Use when writing or reviewing contained Zerospin backend behavior tests,
  exercising registered commands and recorded external work, or deciding what
  makeSystemHarness proves.
metadata:
  purpose: Verify authored command behavior with real declarations and isolated providers.
  type: core
  library: '@zerospin/sdk'
  library_version: '46.0.0'
requires:
  - zerospin-parallel-models
---

# Test authored backend behavior

Load `pnpm exec intent load @zerospin/sdk#zerospin-parallel-models` before
constructing test data.

Use `makeSystemHarness` from `@zerospin/sdk/testing` in scoped `it.effect`
tests from `@effect/vitest`. Supply the application's actual System and registered
releases. Create and change model rows through commands; do not insert fixtures
directly into model tables.

Push the command under test, then call `harness.flush()` to execute queued
external and command operations, including registered command continuations, before querying or asserting their effects.
Substitute provider services with Effect Layers; never call live providers.
Keep setup local and concise, with one representative success and rejection
where those outcomes exist.

The harness accepts complete Actor, Agent and System commands through `push`.
Session commands carry verified facts and the Node, Session and push position.
Check the exact grant, Actor guard and selected reads. Exercise a change in
authorization between admission and execution. Shared callbacks receive the
complete payload without claims or delivery metadata. The Agent’s `commandSchedules` grant Agent-only contracts.
To test scheduling, push the owner command, advance `TestClock` past the deadline,
call `harness.flush()` and query the committed row. To test a delayed delivery,
push the Agent command with its original `{ resourceId, dueAt }` after changing
eligibility. Check that only the intended work occurred. The Layer
factory's `getServiceApi(release).actors.system()` exposes named commands
that yield an `ICommandOutcome`. Assert `outcome._tag`, the corresponding
`outcome.success` or `outcome.failure`, and `outcome.finalizedAt` when the
original time matters. The harness does not verify credential authentication or distributed
admission; test those at their actual runtime boundaries.
Contained tests verify authored behavior, not Durable Object delivery, browser
synchronization, or production behavior.

Run the application's existing backend test target through its workspace Nx
command when configured. Keep type/build checks distinct from behavioral
evidence, and report any required check that remains unrun.
