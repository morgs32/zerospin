# Zerospin live Workerd experiment

## Setup

The control is Zerospin revision `9f92eb2dda4de7b7507540dccfb5b906433081e2` with shared measurement instrumentation and process batching disabled. Each experiment phase used the same commit for both arms, with the temporary branch suffix switching batching on for Vitest jobs. Both arms used the full CI workflow, seven existing Vitest groups, the existing build and deadline settings and the same two-worker limit. The previous compilation-cache experiment and Examples split were left unapplied. GitHub runs were dispatched about 12 seconds apart within each pair, with the order reversed in the second pair. The workflows can overlap and job times include normal runner, dependency and cache variation.

The 50 Workerd files produced 77 Vitest projects: 34 SystemWorker runners, 23 Service release runners, 18 Aggregate release runners and 2 AgentWorker runners. Four pinned projects use separately assembled fixtures and were ineligible for batching. Every project kept its file filter, project name, variant context, per-project `config` alias and Vite transforms. The runner entry point must retain the same class identities as prototype spies in the test. Worker placement also configures SystemRepo, Chain, release and Agent namespaces, predecessor and RPC bindings, release snapshot metadata, R2 buckets and any test-specific instrumentation. The [project placement map](workerd-placements.json) lists runner, file, configuration and release identities. The [discovery map](project-files.json) matches the baseline's 227 project/file pairs.

In Cloudflare Vitest plugin 1.4.7, Vitest creates a pool worker for each isolated file. `CloudflarePoolWorker.start()` resolves that project's options and calls `new Miniflare()`. Miniflare's runtime spawns Workerd. The plugin opens the named runner's Durable Object WebSocket and sends that project's Vitest context and module requests. Ordinarily `stop()` closes the socket and disposes Miniflare. Miniflare 5.20261019.2-beta updates runtime configuration by restarting its process, so the prototype supplied both complete graphs when starting one process. It kept a separate runner socket for each and disposed Miniflare after both leases ended.

The prototype grouped at most two simultaneously starting projects with the same runner entry point, within a 20 ms window. It rewrote companion Worker and internal binding references per graph, partitioned Durable Object namespaces and R2 bucket IDs, and added a per-graph Cache API partition because Miniflare's cache Durable Object uses cache namespace alone by default. Independent entry points, fixture metadata and bundling still ran for every project.

## Isolation

Two named test files exercised the same object names and storage keys, swapping the writer and reader. Both orders passed checks for runner and companion Durable Objects, scheduled and fired alarms, R2, the Cache API, JavaScript globals, module mocks, scalar bindings and companion service routing. The trace showed two PIDs in each isolated control and one PID in each shared run.

The writer's pending `waitUntil` operation committed an R2 write after the pool released its file in both shared runs. The reader still could not see the write in its own bucket. The isolated controls killed the writer's Workerd process before releasing that operation. Sharing also couples failures and shutdown at the process level. [Control A](isolation-probe/0-a.txt) · [Control B](isolation-probe/0-b.txt) · [Shared A](isolation-probe/1-a.txt) · [Shared B](isolation-probe/1-b.txt)

The initial full CI runs found an additional isolation failure. Both batched runs paired the Account V1 and V2 Aggregate adapter projects. The projects each call `cloudflare:test`'s `reset()`, which awaits Workerd's `deleteAllDurableObjects()` for the entire process. The sibling project lost its Durable Object state and 33 test cases failed in each initial batched run. The affected command and case identities are in the [CI inventory evidence](ci-inventory-evidence.json).

The guarded experiment excluded the 57 non-pinned project identities whose spec files reference process-wide controls. The 16 remaining eligible project identities retained the same four-role compatibility rule. This is a textual guard for the current test tree, so an indirect use through a helper would need its own check. The narrow pairing of `retire-recorded-command` and `retire-release-registrations` passed both existing tests with a single PID locally, and both tests passed with two PIDs in the control. The guard does not restore per-file termination of outstanding work. [Local suite evidence](local-suite-evidence.json)

## Full GitHub Actions CI

Every first attempt executed the same multiset of **3,943 case identities across 227 project/file pairs**, including **1,301 Workerd cases across 77 project identities**. The named non-default variants accounted for 227 Workerd cases. The comparison used full test names and project/file identifiers with multiplicity, checked against the control and the prior baseline. Test outcomes differed where the table records failures.

| Phase and pair | Control first attempt                                                                     | Batched first attempt                                                                     | Workerd starts, control → batched | All job runner time, batched minus control |
| -------------- | ----------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------- | --------------------------------: | -----------------------------------------: |
| Initial 1      | [4m 55s, failed](https://github.com/morgs32/zerospin/actions/runs/53144957989/attempts/1) | [4m 40s, failed](https://github.com/morgs32/zerospin/actions/runs/53144934272/attempts/1) |                           77 → 76 |                                      −118s |
| Initial 2      | [4m 17s, passed](https://github.com/morgs32/zerospin/actions/runs/53145191362/attempts/1) | [4m 15s, failed](https://github.com/morgs32/zerospin/actions/runs/53145215329/attempts/1) |                           77 → 76 |                                      −103s |
| Guarded 1      | [4m 21s, failed](https://github.com/morgs32/zerospin/actions/runs/53145632528/attempts/1) | [4m 09s, passed](https://github.com/morgs32/zerospin/actions/runs/53145657321/attempts/1) |                           77 → 77 |                                       +90s |
| Guarded 2      | [6m 12s, passed](https://github.com/morgs32/zerospin/actions/runs/53145851277/attempts/1) | [5m 45s, passed](https://github.com/morgs32/zerospin/actions/runs/53145825092/attempts/1) |                           77 → 77 |                                       −55s |

First-attempt workflow time spans dispatch creation through attempt completion. Runner time sums each completed job's duration and excludes skipped jobs. The initial batched runs reproduced the same 33 Aggregate failures on their failed-job reruns and never reached green. The first control reached green in **8m 40s** after a Team Chatroom identity timeout. The first guarded control reached green in **7m 55s** after an Agent import checkpoint assertion failed. The other green runs passed on their first attempt.

The guarded batched workflows finished 12s and 27s sooner, while their total runner time moved in opposite directions. Both started 77 Workerd processes, so there was no runtime-startup saving to attribute those wall times to. With the test runner's two-slot schedule, the 16 eligible projects did not reach the pool's co-start window with compatible partners in these full runs.

[First attempts and reruns](ci-attempts.csv) · [Per-job timings](ci-jobs.csv) · [Matched differences](ci-pairs.csv) · [Time to green](ci-time-to-green.csv) · [Inventory comparison](ci-inventory-evidence.json)

## Recommendation

Keep the file-scoped Workerd process boundary. The prototype verified that some fixtures can share a process and maintain isolated state, but process-wide resets and file teardown still require a process boundary under the tested lifecycle. Guarding the global resets yielded zero fewer starts in the full CI schedule. The disposable checkout and all four temporary benchmark branches were removed.
