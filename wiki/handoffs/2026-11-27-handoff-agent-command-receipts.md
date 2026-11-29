# Handoff for `ServiceChain.agentCommandReceipts`

**Date** 2026-11-27

**Resolved by [MOR-532](https://linear.app/morganatwork/issue/MOR-532).** Production ServiceAgentNodeRepo recovers delivery from its locally installed Agent version and push checkpoint. The direct RPC, its table and its test were removed. The remaining sections describe the earlier investigation.

## Goal

Pick up the hosted Service Agent admission test fix. The failure surfaced during MOR-530 verification. The Actor projection change landed in `f501c6b`. The Agent test edit is still uncommitted on local `main`.

## Current behavior

1. A hosted Service Agent calls `ServiceChain.admitAgentCommand(scope, command, checkCurrentBuild)`. A first eligible admission appends the command and inserts its identifying fields, payload and assigned `serviceIndex` into `agentCommandReceipts` in one transaction.
2. Retrying the identical command ID and contents returns the original `{ commandId, serviceIndex }`, including after the originating build retires. A reused ID with different contents fails. The separate `admitFromServiceAgentNode` entry point tracks a producer generation and position.
3. `compactServiceHistory` deletes covered rows from `commands`. It leaves `agentCommandReceipts` in place. The hosted test waits for finalization and restarts the Chain. It does not establish that compaction has passed that command.

## Done

Commit `03e37bb` made the typed table part of the baseline and removed the historical ServiceChain migrations. The failing test still dropped the table before admission, then reconstructed an obsolete serialized-command layout and edited the migration ledger before restart. The working-tree fix removes those two setup blocks. The split Worker fixture still evicts the real ServiceChain, checks duplicate concurrent admissions and verifies retry, conflict and retired-build behavior.

The full Workerd run passed after this edit. Vitest reported **225 tests passed and 389 were skipped** across 47 passing files and one skipped file. The workspace test typecheck and the changed file’s lint and formatting checks passed. A separate verbose rerun of the split project was interrupted before producing a result.

```sh
pnpm nx run zerospin:test -- --project 'workerd/*'
```

## Remaining

1. Review the uncommitted diff in `packages/system-worker/tests/agent-node-service/agent-node-service.workerd.spec.ts` and decide whether to commit it. In a fresh checkout, the edit can be recovered by removing the two historical schema setup blocks from the hosted admission case and retaining the eviction after finalization.

## Open decisions

The test fix changes no production behavior. A redesign of hosted Agent retry storage is a separate decision. Before changing the table or its retention, establish which callers need to recover an original `serviceIndex` after compaction or build retirement, and for how long. The AgentNode producer checkpoint belongs to a different RPC contract.

## Suggested skills

1. `$implement` to finish the reviewed test fix.
2. `$nx-run-tasks` to rerun the existing Workerd suite if the diff changes.

## Pointers

1. [Hosted admission Workerd test](https://github.com/morgs32/zerospin/blob/5d6d9f0a1dc6e9c73c4ad5481e52f19d6ba1e9a2/packages/system-worker/tests/agent-node-service/agent-node-service.workerd.spec.ts)
2. [ServiceChain admission entry points](https://github.com/morgs32/zerospin/blob/5d6d9f0a1dc6e9c73c4ad5481e52f19d6ba1e9a2/packages/system-worker/src/ServiceChain/ServiceChain.ts) · [Admission transactions](https://github.com/morgs32/zerospin/blob/5d6d9f0a1dc6e9c73c4ad5481e52f19d6ba1e9a2/packages/system-worker/src/ServiceChain/admitServiceAgentCommandTx.ts)
3. [Table declaration](https://github.com/morgs32/zerospin/blob/5d6d9f0a1dc6e9c73c4ad5481e52f19d6ba1e9a2/packages/system-worker/src/ServiceChain/serviceChainDbConfig.ts) · [Migration list](https://github.com/morgs32/zerospin/blob/5d6d9f0a1dc6e9c73c4ad5481e52f19d6ba1e9a2/packages/system-worker/src/ServiceChain/serviceChainMigratableDORepoConfig.ts) · [History compaction](https://github.com/morgs32/zerospin/blob/5d6d9f0a1dc6e9c73c4ad5481e52f19d6ba1e9a2/packages/system-worker/src/ServiceChain/compactServiceHistory.ts)
4. [Workerd project selection](../../vitest.workerd.config.mts) · [MOR-530](https://linear.app/morganatwork/issue/MOR-530)
