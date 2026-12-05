# MOR-587 handoff — first-admission IDs and alpha cutover

**December 5, 2026.** The receiving chat’s first deliverable is a verified set of Linear sub-issues for [MOR-587](https://linear.app/morganatwork/issue/MOR-587/assign-uuidv7-command-ids-on-first-chain-admission-and-acknowledge). Use the [to-tickets skill](../../../home/skills/to-tickets/SKILL.md). Read the parent and its existing children, reuse matching issues, and give each slice an observable acceptance check. Record prerequisites with native `blockedBy` relations. Read back the children and dependencies, check coverage against the parent, and return their links.

## Release cutover

Morgan chose a hard cutover for MOR-587. Discard old originals and start the affected producers and receiving System from empty command storage. Verify that an old pending push stays out of the new history. The reset belongs to implementation after identifying the exact System, environment and storage. [ADR 033](../adrs/033-node-to-chain-admission.md#release-cutover)

The proposed release is the next available fixed-group alpha after acceptance. On December 5, upstream `main` had already allocated `1.0.0-alpha.16` to deploy bundle version 2. `1.0.0-alpha.17` is the next candidate. Recheck before packaging. [Upstream changelog at the checked commit](https://github.com/morgs32/zerospin/blob/1371ac30a0d723fc60ed56899afaee4cd48bb283/CHANGELOG.md)

## Settled design

Chain-to-Chain delivery uses the lifetime four-field mapping. Both Aggregate and Service Agent admissions return only `{ agentVersion, acknowledgedPushIndex }`. The originating Agent installation retires the prediction when it applies the selected command’s delta with its private `pushIndex`. [Chain-to-Chain admission replies](../adrs/033-node-to-chain-admission.md#chain-to-chain-admission-replies) · [Agent admission replies](../adrs/033-node-to-chain-admission.md#ordered-agent-push-replies)

[ADR 033](../adrs/033-node-to-chain-admission.md) and MOR-587 record the per-Chain monotonic UUIDv7 format, rollback and rollover behavior, typed browser retry responses, early final-command matching, Agent staging without an ID, and external continuation recovery by the parent command’s `id` and `operationIndex`. The Chain assigns each admitted child its own ID. Local commits `1263631` and `d74f45d` record the UUIDv7 and external continuation decisions. Direct System calls are fresh invocations. Package selection and workerd verification remain open.

## Work the tickets must cover

1. Reconcile current upstream `main` with the scoped MOR-587 work in this checkout. The local design commits through `5ce120c` and the scoped diff from `8087d6f` identify the earlier work. Preserve unrelated changes. The partial implementation allocates IDs on Nodes while the receiving Chains still expect IDs derived from Node positions. Replace those paths and the superseded MOR-587 ID migration with the agreed first-admission flow.
2. Identify the exact development System, environment and affected storage from configuration before the authorized reset. Initialize clean storage and run the canonical issue’s acceptance cases, including live browser verification at the configured [Shopping routes](../../examples/shopping/AGENTS.md). Earlier Node, workerd and native test results predate this design.
3. Recheck upstream `main` and the public npm registry for the next available alpha. Use the [fixed-group release workflow](../../README.md#public-npm-prereleases), follow CI through publication, and verify the public SDK import, CLI startup and final `alpha` tag for every group member. Record the commit, clean-storage verification, CI run, exact version and public npm evidence on MOR-587. Close the issue and archive this handoff after verified completion.
