## Daily choices record

**2026-11-22** Work on local `main` and commit upstream changes there. Morgan runs the hosted customer development deployment and verifies that the original client retains read and write access after the second deploy.

# AGENTS.md

## Pre-release hard cutover

This project is in development. Fix the current development line and move
in-scope consumers forward. Do not create backports or maintenance branches.
Storage resets require explicit authorization.

**Temporary: retain this policy until the maintainer explicitly removes it.** Replace superseded designs outright, including in-scope callers, tests, and docs. Except for the connected Node storage upgrade policy below, no compatibility aliases, dual paths, fallback decoders, legacy fields/tables, translation migrations, version shims, or compatibility-only tests without explicit approval in this chat. Existing compatibility code is not precedent.

For connected browser AggregateNode and ServiceNode schema changes, update the
current Drizzle tables and append ordered SQL in the family’s `aggregateNodeDatabase`
or `serviceNodeDatabase` declaration. Each step must preserve original command
identity, binding, meaning, order and producer progress. Run it locally under
the Node lease and commit it with its migration record. If an older format has
an outstanding prerequisite the new reader cannot honor, keep the original
and report the blocker. [Connected storage](docs/content/reference/browser.md#connected-browser-storage-upgrades)

Other changed fixed schemas continue to require empty affected storage unless
a supported upgrade path is explicitly approved. Storage resets always require
explicit authorization. This policy permits upgrade implementation; it does
not imply that an upgrade path already exists.

**Reject incompatible deployments before changing durable state.** Check the
candidate against retained declarations and the source storage expected by any
migration using a read-only preflight. A rejection must report the conflict
while the serving Worker and its storage stay usable. Run this check before
DDL, ledger writes, catalog changes, or any candidate activation that can
perform them. Check both the retained catalog and physical layouts, including
a declared owner that can open its first Chain during rollout. Recheck the
reviewed source under the write guard. A reset is a separate decision.
[Deployment preflight](docs/content/guides/develop-and-deploy.md#inspect-storage-before-a-framework-rollout)

## Zerospin parallel models

After seed, all data in Zerospin's parallel models must be created or changed
only by command execution or command replay. An admitted session command
originally executes on its addressed owner release. Each release materializes
its own models from the shared command history and can record a different replay
outcome. An Aggregate `branchFrom` pages the declared predecessor’s command-derived
resources for the same Aggregate instance and inherits evaluated history through
the inclusive checkpoint on the final resource page. Both releases bind the same
model names and versions. An Aggregate `rebuildFrom` evaluates its predecessor’s
commands through the admitted position at enrollment. Both receive later commands
from AggregateChain.
A Service release declares its predecessor. A Service `branchFrom` release initializes
its models by paging the declared predecessor’s command-derived resources and
inherits its evaluated history through the same checkpoint. Subsequent changes
follow ordinary command execution or replay. ServiceChain retains admitted commands until publication-backed compaction.
Authored queries, authentication, external requests, and helpers must not
directly populate, backfill, synchronize, or repair model rows.
See the central [parallel-models skill](packages/sdk/skills/zerospin-parallel-models/SKILL.md).

## Working rules

- Create commands and call the applicable execute, push, or send API directly at the call site. Never wrap command creation or any of these calls in a helper. Follow this rule in implementation code, seeds, tests, documentation examples, and design snippets.

- When handing off a pull request for review, mark it ready for review and
  wait for the Codex code review of the current head commit to finish.

- For UI work, always look for an existing shadcn-style component backed by Base UI first. If none fits, adapt shadcn's Base UI version or compose Base UI primitives with the project's existing styles. Build a custom component only when those options cannot meet the requirement.

- If the contract is not on an aggregate/service release it's not supported.

- The maintainer **FORBIDS adding `ownerKind`, EVER**. Use explicit domain methods instead. Do not recreate the same domain switch under another property name.

- Name every authored TypeScript type alias and interface with `I` followed by a PascalCase name, such as `IPaymentsSession`. This includes local types, component props, inference helpers, type predicates, and test/story types. Preserve names required by external declaration merging and leave generated or third-party declarations unchanged. Generic type parameters, classes, and runtime values are not type aliases or interfaces.

- Keep [tests and fixtures concise](tests/README.md#choosing-recovery-cases). Use representative successes and failures for ordinary behavior. Cover every independent identity, authorization and data integrity guard and meaningful boundary. Check exact refusals and the absence of forbidden side effects.
- Test shared behavior once at its owner. Keep distinct implementations, runtime wiring and failure windows independently runnable. Use named tables for inputs with the same actions and expectations. Keep a sequence together when later steps depend on earlier state. Share setup, fault controls and reads. Keep command creation, actions, fault timing and assertions visible in the test. Use deterministic barriers for races.

- Method profiles (`*.profiles.ts`) contain exactly one representative success profile and one representative rejection profile when those outcomes exist. Keep canonical declarations, seed rows, and lazy setup returning the invocation in that file. Capture with `profileUtils.capture` and put outcome/span-tree inline snapshots in the sibling `*.profiles.spec.ts`. Captures retain the native Exit and Effect failure stacks; successful spans do not promise authored source fields. Use `--mode profile` for bounded, redacted argument/result snapshots. Do not catalogue every error code or input permutation.

- NEVER iterate a record with `for (const [key, value] of Object.entries(record))`, including `for (const [contractName, binding] of Object.entries(agent.contracts))`. Use `mapValues` from `es-toolkit` with `(value, key)` callbacks for record traversal and validation.

- Avoid the ambiguous word “target” when a specific domain term is available. Name the referenced entity and qualify its identity fields. For example, use “async contract name/version, such as `processExternalPayment@1.0.0`, within the retained owner/actor context” instead of “target name/version”; that phrase could otherwise mean an actor, service, or delivery destination.

- Use canonical terms consistently in code, docs, plans and explanations: **admitted command**, **`serviceIndex`**, **`outcome`** and **`dispositionChainHash`**. `outcome` is `{ result: Success | Failure, finalizedAt }`; branch selection uses `outcome.result._tag`, and `finalizedAt` sits outside both result branches. Aggregate `IEvaluatedAggregateCommand` retains the full admitted command with canonical `id`. Explain these terms without substituting informal synonyms.

- Values typed as `ICommand` or any encoded, admitted, retained, or evaluated command remain commands. Never call these values “receipts” in variables, comments, documentation, or explanations. Use `admittedCommand`, `retainedCommand`, or `evaluatedCommand` as appropriate.

- In explanations, including plain-language summaries, name the exact component, method or field. Never substitute vague labels such as “worker”, “server”, “receiver” or “system” for a known component such as `AggregateVersionRepo`. State which component performed which operation and which durable fact proves it. Keep admission, execution commit, dispatch acknowledgement and `outcome` retention distinct; do not collapse them into unexplained “accepted”, “done” or “confirmed”. Simplify the language without blurring ownership or lifecycle meaning.

- Please remember that we are using transaction boundaries whenever possible, synchronous ones even.

- A Durable Object that owns a materialized resource view must not also own retained command, event, execution, audit or projected history. It may own materialization checkpoints and complete pending delivery rows, committed atomically with resource changes. Delete dedicated delivery rows after durable receiver acknowledgement; fanout payload deletion requires acknowledgement from every covered subscriber. Queues that read retained Chain history advance acknowledgement state or subscriber cursors without deleting that history. Retention follows the row’s responsibility, not whether its owner is named Repo or Chain.

- Do not soften well-supported conclusions out of humility or a desire to agree. Make sound architectural arguments firmly, explain concrete failure modes, and treat correctness requirements as requirements—not optional caveats. Reconsider when evidence changes, not merely when challenged. Express genuine uncertainty precisely.

- Take initiative to make this repo more obvious. In the area you are working, remove redundancy and bloat: duplicates, unused paths, and names that hide what the thing is. Delete that cruft. Do not rename it and keep it, and do not explain it as a second concept.

- When weighing a smaller change against a clearer data model or architecture, **always prioritize the clearer data model or architecture**.

- Use `$use-morgs32-wiki-patterns` and [scoped execution](../home/skills/use-morgs32-wiki-patterns/references/patterns/tooling/scoped-execution.md). These local rules take precedence.
- Use `$grill-with-docs` for unsettled design questions. Keep proposals and their reasoning in conversation. Use `$to-spec` for agreed work in Linear team MOR, `$to-tickets` for slices and `$handoff` for a new thread. Keep verification with the issue or in chat for ad hoc work.
- Use `$implement` for approved work, including cleanup and verification. Never add `ALLOWED_CAST` without explicit user authorization.

## Runtime conventions

- Name the exact owner, key fields and source of each identity. Distinguish authenticated facts from caller selections. Use separate Aggregate and Service methods. Keep the complete encoded command and provenance at boundaries where they are required.
- Put one concrete versioned declaration or session definition in its own module. Keep versioned imports, name registry keys explicitly and list models at each use site. Build upgrades before `makeSystem` finalizes lineage. Resolve commands and models from the addressed release. Never merge unrelated registries to satisfy a lookup.
- Decode unknown input once at each receiving boundary before side effects. Keep internal methods typed. Use `mapParseError` for schema failures. Declare capability methods with `rpcMethod` in same-named folders and expose them with `makeRpcApi`. Bind authenticated context through `Initialized`. Keep gateway and receiver documentation in sync. See [the Aggregate query boundary](packages/system-worker/src/SystemApi/executeAggregateQuery/executeAggregateQuery.ts).
- Keep tracing at the named operation. Return the method's declared envelope for domain outcomes. Handle transport failure separately. In Ink commands let [ProcedureStepError](packages/cli/src/ProcedureStep/ProcedureStepError.tsx) set the exit code and [ProcedureNextStep](packages/cli/src/ProcedureStep/ProcedureNextStep.ts) render the next step only on success.
- Keep physical names in the owner’s name codec. Resolve stubs via the Repo’s lookup. Persist the exact prefixed name where delivery requires it. Define each database config once and use table-owned codecs for storage. Never store canonical byte copies in SQL or replace them with a fingerprint without examining the reader and the invariant. Use [the admission transaction](packages/system-worker/src/AggregateChain/admitFromAggregateNode/admitFromAggregateNode.ts) for producer progress.
- Read directly from the database. Use `makeTx` for writes that must commit together and `withSavepoint` for partial rollback. Keep network work outside synchronous transactions. Append immutable migrations with their expected source tables. Preserve the [activation and recovery order](docs/content/handbook/system-runtime.md).
- Arm recovery through `repoAlarms.commitWithRecovery` before producing durable work. Attach drains to the Repo's recovery registry and Agent deadlines to its wake registry. A retry must keep the exact unacknowledged work. Keep cooldowns in memory and derive remaining work from stored progress.

## Test ownership

- Keep Storybook stories outside `examples/` visual. Use props or fixtures for preview states and keep ordinary manual interaction. Interaction tests belong only in Zerospin examples.
- Put new or relocated framework runtime, browser and compiler cases in the runnable example that owns the scenario. Keep app-specific assertions with the app and the public SDK harness in its package.

## Existing local development URLs

Use only this repository's existing, configured Portless `.localhost` URLs and
`__dev` sign-in routes for local development and permitted browser verification.
Reuse the documented URLs and running services; start or restart those same
configured services when needed. Do not substitute raw `localhost:PORT` or
`127.0.0.1:PORT` URLs, create extra aliases or subdomains for verification, or
start parallel app servers merely to obtain a fresh browser origin. Keep any
authorized storage isolation behind the existing URLs and follow this
repository's storage rules. Use a different origin only when the user explicitly
requests it.

For Team Chatroom, [sign in as Red](https://team-chatroom.zerospin.localhost/__dev/log-me-in/red)
or [sign in as Blue](https://team-chatroom.zerospin.localhost/__dev/log-me-in/blue).
See the [Team Chatroom instructions](examples/team-chatroom/AGENTS.md) for the
fixture accounts, seed configuration and attachment access each Team can verify.
See each example’s `AGENTS.md` for its development URLs and sign-in routes.

## Documentation ownership

- The [docs app](docs/README.md) serves application developers and maintainers. Explain architecture, vocabulary, guarantees, handoffs and recovery once in the Handbook. Put tasks in Guides and public APIs and configuration in Reference.
- Update affected articles and links during implementation. Use `$annotate` for local ordering, rationale and transaction boundaries. Verify against current source and tests. Keep private material, issue history and speculative designs out of published docs.
- Keep package, example and test READMEs focused on their distinct operational purpose. Do not create source-module READMEs.

## Ideal method shape

Make the sequence easy to follow from top to bottom. For example,
[`makeSystem`](packages/core/src/system/make/makeSystem/makeSystem.ts)
checks the complete composition before it finalizes any contract lineage.
Its validation steps read in order.

```ts
const system = decodeSystemProps(props);
validateDeclarationMetadata(system);
validateReleaseRegistries(system);
validateAggregateContractVersions(system);
validateServiceContractVersions(system);
validateCommandOperations(system);
validatePinnedApiReads(system);
validateActorVersions(system);
validateServiceModelOwnership(system);
validateAgentReleases(system);
```

Let the parent method read as a short list of named domain steps. Each called procedure should own a cohesive responsibility, with a name that makes its work obvious. Keep transaction boundaries and required sequencing intact. This is an ideal worth striving toward, not a line-count quota: extract meaningful work, avoid forwarding wrappers, and keep simple operations inline when that is clearer.

<!-- nx configuration start-->
<!-- Leave the start & end comments to automatically receive updates. -->

## General Guidelines for working with Nx

- For navigating/exploring the workspace, invoke the `nx-workspace` skill first - it has patterns for querying projects, targets, and dependencies
- When running tasks (for example build, lint, test, e2e, etc.), always prefer running the task through `nx` (i.e. `nx run`, `nx run-many`, `nx affected`) instead of using the underlying tooling directly
- Prefix nx commands with the workspace's package manager (e.g., `pnpm nx build`, `npm exec nx test`) - avoids using globally installed CLI
- You have access to the Nx MCP server and its tools, use them to help the user
- For Nx plugin best practices, check `node_modules/@nx/<plugin>/PLUGIN.md`. Not all plugins have this file - proceed without it if unavailable.
- NEVER guess CLI flags - always check nx_docs or `--help` first when unsure

## Scaffolding & Generators

- For scaffolding tasks (creating apps, libs, project structure, setup), ALWAYS invoke the `nx-generate` skill FIRST before exploring or calling MCP tools

## When to use nx_docs

- USE for: advanced config options, unfamiliar flags, migration guides, plugin configuration, edge cases
- DON'T USE for: basic generator syntax (`nx g @nx/react:app`), standard commands, things you already know
- The `nx-generate` skill handles generator discovery internally - don't call nx_docs just to look up generator syntax

<!-- nx configuration end-->

<!-- graft:start -->

## Graft (optional)

Use `graft ask "<question>" --source` to locate context, `graft skeleton <file>` for signatures, or `graft callers <symbol>` for indexed edges. Verify current source; ranked results are not exhaustive. Use `rg` for exhaustive searches, reuse findings, and refresh the graph only when needed.

<!-- graft:end -->

## Start from first principles

In design discussions and implementation, name the required behavior and sketch
the simplest end-to-end flow you’d build today before using existing code as a
starting point. Show the underlying calls. Keep a wrapper, state, or handoff only
if you can name the problem it solves. Remove machinery the design no longer needs.
