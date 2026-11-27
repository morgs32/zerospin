# Aggregate branchFrom inherits through the final resource page

**2026-11-27** · [MOR-529](https://linear.app/morganatwork/issue/MOR-529/choose-the-aggregate-branchfrom-checkpoint-on-the-final-predecessor) was implemented and verified. The original handoff below describes the starting point.

## Goal

For one Aggregate instance, the final page from V1 determines where V2 begins evaluating commands under its own release. If V1 executes command 247 while V2 is paging, a final checkpoint of 247 means V2 inherits V1’s `outcome` for 247. A checkpoint of 246 means V2 evaluates 247 itself. We accept that two branches enrolled together can finish at different positions. `rebuildFrom` keeps its fixed enrollment watermark.

## Done

1. [MOR-522](https://linear.app/morganatwork/issue/MOR-522) implemented the Service protocol. [MOR-523](https://linear.app/morganatwork/issue/MOR-523) implemented Aggregate paging with the earlier fixed cutoff. [MOR-528](https://linear.app/morganatwork/issue/MOR-528) implemented same-release actor initialization. MOR-529 concerns owner release branching.
2. The existing [page importer](https://github.com/morgs32/zerospin/blob/70c66be97dc96065969370e20056bd3e6fdae3bf/packages/system-worker/src/resourceBranch/importBranchPage.ts) commits staged changes with the cursor. The successor [AggregateVersionChain](https://github.com/morgs32/zerospin/blob/70c66be97dc96065969370e20056bd3e6fdae3bf/packages/system-worker/src/AggregateVersionChain/initializeBranchHistory/initializeBranchHistory.ts) already checks the predecessor’s published `dispositionChainHash` at the supplied checkpoint and recognizes a repeated initialization.

## Remaining

1. Start with [Service compaction](https://github.com/morgs32/zerospin/blob/70c66be97dc96065969370e20056bd3e6fdae3bf/packages/system-worker/src/ServiceChain/compactServiceHistory.ts) and [branch acknowledgement](https://github.com/morgs32/zerospin/blob/70c66be97dc96065969370e20056bd3e6fdae3bf/packages/system-worker/src/ServiceChain/acknowledgeServiceBranch.ts). Pin the compaction floor on enrollment, hold the child’s replay, and release the pin when the verified final checkpoint is acknowledged. In the [Aggregate importer](https://github.com/morgs32/zerospin/blob/70c66be97dc96065969370e20056bd3e6fdae3bf/packages/owner-release-worker/src/AggregateVersionRepo/initializeAggregatePredecessor.ts), a zero floor can coexist with a nonempty predecessor. Read the page even at zero.
2. Trace both waits on original execution. The [SQL delivery query](https://github.com/morgs32/zerospin/blob/70c66be97dc96065969370e20056bd3e6fdae3bf/packages/system-worker/src/AggregateChain/readDeliverableAggregateCommand.ts) fences later commands, and [`executeCommandsThrough()`](https://github.com/morgs32/zerospin/blob/70c66be97dc96065969370e20056bd3e6fdae3bf/packages/system-worker/src/AggregateChain/executeCommandsThrough/executeCommandsThrough.ts) explicitly waits for pending branches before draining. Keep alarm-driven branch recovery. If 247 is addressed to V2, V2 must be able to finish importing V1 through 246 without waiting for 247 to finalize.
3. Revise the existing [Aggregate Workerd scenarios](https://github.com/morgs32/zerospin/blob/70c66be97dc96065969370e20056bd3e6fdae3bf/packages/system-worker/tests/aggregate-time/aggregate-time.workerd.spec.ts). The child-addressed command test currently waits for a spy on `catchupAggregatePredecessor()`. Synchronize on resource paging so the test still exercises original execution. MOR-529 lists the compaction, retry, and mixed branch/rebuild acceptance cases.
4. Update the [repository rule](https://github.com/morgs32/zerospin/blob/70c66be97dc96065969370e20056bd3e6fdae3bf/AGENTS.md) and the Aggregate cutoff section of [ADR 025](https://github.com/morgs32/zerospin/blob/70c66be97dc96065969370e20056bd3e6fdae3bf/wiki/adrs/025-canonical-published-history-handoff.md#aggregate-initialization-cutoff-2026-11-19) alongside the implementation. The issue lists the other active documentation and the storage preflight requirement.

## Suggested skills

1. `$implement` — carry MOR-529 through the existing Workerd scenarios and record the results.
2. `$use-morgs32-wiki-patterns` — consult the transaction, fanout and Repo lifecycle patterns while changing enrollment and compaction.
3. `$code-review` — review the final diff against MOR-529, including command delivery while a child is initializing.
