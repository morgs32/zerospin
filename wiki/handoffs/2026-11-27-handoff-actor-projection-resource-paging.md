# First-open resource paging for actor projections

**2026-11-27 · Design handoff.** Explore initializing a fresh `ServiceActorVersionRepo` (SAVR) or `AggregateActorVersionRepo` (AAVR) from its own release’s command-derived resources. The agreed actor bootstrap protocol and verification criteria are tracked in [MOR-528](https://linear.app/morganatwork/issue/MOR-528).

## Goal

Let a new actor open at a coherent checkpoint without processing every historical command. One report described a fresh identity timing out after 45 seconds on a 246-slide collection and succeeding on retry. The report did not establish which call timed out. The user wants a first open to stay loading while initialization progresses.

## What exists

1. [MOR-522](https://linear.app/morganatwork/issue/MOR-522/initialize-service-branches-by-paging-predecessor-resources-from) and [MOR-523](https://linear.app/morganatwork/issue/MOR-523/initialize-aggregate-branches-from-predecessor-resources-at-the) implemented owner-release `branchFrom` resource paging in commits `03e37bb` and `009ac7e`. The `resourceChanges` index supports paging live model rows and deletion markers. The [page reader](../../packages/system-worker/src/resourceBranch/readResourceChangePage.ts) returns an inclusive final checkpoint. The [Service](../../packages/owner-release-worker/src/ServiceVersionRepo/initializeServiceBranch.ts) and [Aggregate](../../packages/owner-release-worker/src/AggregateVersionRepo/initializeAggregatePredecessor.ts) initializers show how to resume an import. Service and Aggregate have different watermark rules.
2. Fresh [SAVR](../../packages/system-worker/src/ServiceActorVersionRepo/ServiceActorVersionRepo.ts) and [AAVR](../../packages/system-worker/src/AggregateActorVersionRepo/AggregateActorVersionRepo.ts) still call their evaluated-command subscriber’s `subscribe()` from `onRepoStartup()` and start from zero. On the Service path, actor selection can read the release’s full model tables. A selected-only seed could omit a slide that a later membership change makes visible.

## Proposed flow and open decisions

1. **Establish eligibility.** Which durable facts prove this actor Repo and actor Chain can start at a new checkpoint? A new browser identity or an empty resource table alone proves too little. Walk through a returning Node with an older checkpoint and pending commands before defining the rule.
2. **Import a coherent model view.** Sketch the calls from SAVR to its same-release SVR, and from AAVR to its same-release AVR for that Aggregate instance. Reuse `readResourceBranchPage()` and the import logic where their guarantees hold. Decide how writes during paging, deletion markers, an empty source, and eviction between pages affect the final checkpoint and suffix enrollment. Check whether branch enrollment would block normal owner writes for each new actor.
3. **Start actor history at the same position.** Suppose the Service import ends at `serviceIndex = 246`. Define the first valid snapshot and what `ServiceActorVersionChain` can establish at 246 before it accepts 247. The Aggregate equivalent uses `aggregateIndex`. Both actor Chains enforce contiguous publication. Distinguish the owner checkpoint from actor-selected history and preserve any existing private command outcomes. Demonstrate recovery if resource import commits and actor Chain initialization or its acknowledgement is interrupted.
4. **Serve the first browser snapshot and resume.** Trace selected rows, checkpoint validation, and the subsequent socket resume across a concurrent command. Use [Service snapshot capture](../../packages/system-worker/src/serviceProjection/captureServiceSnapshot.ts) and [Aggregate snapshot capture](../../packages/system-worker/src/aggregateProjection/getSnapshot/readSelectedResourcesAndCheckpoint.ts) as the current contracts. Once the work remaining on first open is understood, revisit the earlier authenticated socket progress idea if needed. Percentage reporting and `destinationIndex` were exploratory.

## Suggested skills

1. `$grill-with-docs` — settle the fresh-actor eligibility and history boundary with Morgan, one decision at a time.
2. `$use-morgs32-wiki-patterns` — check local ownership, transaction, and delivery conventions.
3. `$to-spec` — capture the agreed actor initialization design in its own MOR issue when requested.

## Prior chats

1. [Hard-cut over Service branch catchup](codex://threads/01a21538-0e1d-7e12-99a2-2989550f87ad)
2. [Plan aggregate branch cutover](codex://threads/01a217f5-427b-7820-9031-eb4dacbd0a6b)
