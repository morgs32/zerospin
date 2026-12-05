---
title: Service Command Admission
updated: 2026-12-04
sources:
  - path: packages/system-worker/src/ServiceChain/ServiceChain.ts
    sha: 8509828ebbf66c757307683035577e3f28590bfa
    lines: 2-920
  - path: packages/system-worker/src/ServiceChain/admitFromServiceNode/admitFromServiceNode.ts
    sha: 4f5bcc47e64c69492cd25d28c7ddb644d7dcc7c1
    lines: 1-39
  - path: packages/system-worker/src/executeDirectServiceCommand/executeDirectServiceCommand.ts
    sha: abddb73818da867a65fe01d8dee4523c4196a9d8
    lines: 1-26
  - path: packages/system-worker/src/ServiceChain/admitFromServiceNode/admitFromServiceNodeTx.ts
    sha: d98d8af170808d8be0574b27eff70725dbacd9ac
    lines: 1-41
  - path: packages/system-worker/src/ServiceChain/appendServiceCommand.ts
    sha: 3e9448f834f3e5da13428bb60a9868760ada841e
    lines: 1-31
  - path: packages/owner-release-worker/src/ServiceVersionRepo/awaitEvaluatedCommand/awaitEvaluatedCommand.ts
    sha: e0be9f933ae3c8c89a183acf20e8cfcaa726b402
    lines: 1-48
  - path: packages/core/src/contracts/CommandSchema.ts
    sha: a0e5b74eadab8851699bfa912359b15280b40a9d
    lines: 1-215
  - path: packages/system-worker/src/ownerOperations/validateReleaseAdmission.ts
    sha: 3e1928e285efe963d146f3a6a8591b6a23fead13
    lines: 1-55
  - path: packages/system-worker/src/ServiceChain/serviceChainDbConfig.ts
    sha: e0573bacadae731bef48cc837a3670586cb9a797
    lines: 130-151
  - path: packages/system-worker/src/ServiceChain/admitExternalContinuation.ts
    sha: 8b656095558562323aeec91daa0674f3aa805540
    lines: 1-191
  - path: packages/system-worker/src/ServiceActorVersionChain/onMessage/admitServiceSocketCommand.ts
    sha: 4c10a999be0f487d8e2c4893689ada4778211eba
    lines: 1-107
  - path: packages/agent-worker/src/ServiceAgentNodeRepo.ts
    sha: 6b4a2b8048790333bf94866e6569039d549b4082
    lines: 1-273
  - path: packages/owner-release-worker/src/ServiceVersionRepo/utils/resolveServiceExecution.ts
    sha: 5972c918abbe033aaf89d17e7610bed65e0baaf6
    lines: 1-101
  - path: packages/system-worker/src/checkAdmission.ts
    sha: c2d60c551a7360af0a4336876416371569ba7ab4
    lines: 15-40
  - path: packages/system-worker/src/ServiceVersionChain/evaluatedServiceCommand.ts
    sha: c19213272996d8f07bf79fe53943ddf691f3b8f3
    lines: 114-174
  - path: packages/system-worker/src/ServiceChain/recordOriginalCommandOutcomeTx.ts
    sha: a7027d2037e1643020b1f9cdbf3c1363a52690e7
    lines: 49-140
  - path: packages/system-worker/src/externalOperations/resolveWorkContract.ts
    sha: 5746d5b653948378f462a85501e7f2c3619059cb
    lines: 1-30
  - path: packages/system-worker/src/ServiceChain/admitDirectSystemServiceCommandTx.ts
    sha: 0419546220d7c16902b482e6d5a5470eb6f1e7d4
    lines: 1-43
  - path: packages/system-worker/src/ServiceVersionRepo/utils/findServiceExecutionContract.ts
    sha: 655886f86ab7e71613a6488ce0bf165299c87158
    lines: 1-17
  - path: packages/system-worker/src/ServiceChain/executeDirectSystemCommand/executeDirectSystemCommand.ts
    sha: 799f539488709d189ed4526a2d00fb6c4edf30ec
    lines: 1-80
  - path: packages/system-worker/src/externalOperations/evaluateForegroundCommand.ts
    sha: fba96bb56bf257f9897bf9856dab08b6d9c650a9
    lines: 1-101
  - path: packages/system-worker/src/externalOperations/invocationRunner.ts
    sha: 1a2d3839b0a6657835e5c99f9073efc2c0049daf
    lines: 1-312
---

ServiceChain durably orders complete admitted commands. Admission assigns
`serviceIndex` and stores null `outcome`; command execution, original outcome
retention and selected publication follow through separate durable boundaries.
[Service execution](./serviceExecution.md) describes external requests and ordinary continuation execution.

## Trigger

1. Actor sessions, automatic Agents and administrative callers submit ordinary input to the ServiceChain bound to `serviceName`.
   - [`ServiceChain.ts:341-375`](../../../packages/system-worker/src/ServiceChain/ServiceChain.ts#L343-L377) — decodes the RPC page, holds original-delivery recovery and wakes execution after admission.
   - [`admitFromServiceNode.ts:17-37`](../../../packages/system-worker/src/ServiceChain/admitFromServiceNode/admitFromServiceNode.ts#L17-L37) — decodes the Service Node batch, checks the bound Service name and validates fresh admissions before one transaction.
2. Administrative Service execution sends the ID-less command to the bound ServiceChain.
   - [`executeDirectServiceCommand`](../../../packages/system-worker/src/executeDirectServiceCommand/executeDirectServiceCommand.ts#L15-L26) — calls `chain.executeDirectSystemCommand({ command })` and decodes the returned outcome.

```mermaid
sequenceDiagram
  autonumber
  participant Caller as executeDirectServiceCommand
  participant Chain as ServiceChain
  participant Repo as ServiceVersionRepo
  Caller->>Chain: executeDirectSystemCommand({ command })
  Chain->>Chain: admitDirectSystemServiceCommandTx(...)
  Chain->>Repo: awaitEvaluatedCommand({ serviceIndex })
  Repo-->>Chain: evaluated parent and external operations
  loop Each external continuation and its external descendants
    Chain->>Repo: inspectInvocation({parentCommandId, operationIndex})
    Chain->>Chain: find admitted continuation by ID
    Chain->>Repo: awaitEvaluatedCommand({ serviceIndex })
  end
  Chain-->>Caller: parent outcome
```

## Annotated workflow steps

1. ServiceChain starts foreground execution for this direct call.
   - [`ServiceChain.executeDirectSystemCommand`](../../../packages/system-worker/src/ServiceChain/ServiceChain.ts#L909-L920) — supplies fresh admission, the Chain’s execution outbox and published-history reader.
2. Validate the command and commit its new ID and `serviceIndex` with admission progress.
   - [`admitDirectSystemServiceCommandTx`](../../../packages/system-worker/src/ServiceChain/admitDirectSystemServiceCommandTx.ts) — calls `appendServiceCommand` to assign the next ordered UUIDv7 ID and append at the next Service position in one transaction.
3. Drive execution through the admitted index and wait on the addressed release.
   - [`executeDirectSystemCommand`](../../../packages/system-worker/src/ServiceChain/executeDirectSystemCommand/executeDirectSystemCommand.ts#L31-L46) — calls `executeCommandsThrough`, obtains the pinned ServiceVersionRepo and calls `awaitEvaluatedCommand`.
4. Inspect the returned evaluation for external assignments.
   - [`evaluateForegroundCommand`](../../../packages/system-worker/src/externalOperations/evaluateForegroundCommand.ts#L29-L38) — selects external operations and waits for each pair of parent command ID and operation index.
5. Wait for delivery of the exact stored submission. A verified content conflict fails the caller’s wait.
   - [`awaitInvocationDelivery`](../../../packages/system-worker/src/externalOperations/evaluateForegroundCommand.ts#L57-L72) — checks the Chain assignment, the executor’s acknowledged enqueue index and any stored conflict.
6. Recover the admitted child’s position in the retained suffix or published history.
   - [`readAdmittedExternalContinuation`](../../../packages/system-worker/src/ServiceChain/admitExternalContinuation.ts#L148-L191) — locates the command by ID in retained or published history and compares any stored submission with the admitted content and original payload failure.
7. Evaluate the admitted child and recursively wait for the external continuations it emits.
   - [`evaluateForegroundCommand`](../../../packages/system-worker/src/externalOperations/evaluateForegroundCommand.ts#L34-L43) — recurses on the settled child and waits for sibling branches concurrently.
8. Return the parent’s own outcome after those evaluations. A disconnected caller leaves durable deliveries and execution recoverable.
   - [`evaluateForegroundCommand`](../../../packages/system-worker/src/externalOperations/evaluateForegroundCommand.ts#L41-L45) — returns the saved parent evaluation’s outcome.

## Authority and producer binding

Ordinary Service commands use scalar `kind: 'actor' | 'agent' | 'system'`.
Actor input keeps complete encoded claims and the exact Actor name/version.
Actor sessions bind their retained capabilities and complete identity; Agent Node
Repos freeze permitted commands and stamp their source Agent identity. ServiceChain
checks each new command against the exact Actor/Agent version and contract map, or
the owner release's explicit `system` grant, then requires the exact contract version. Runtime lineage is used for historical replay, not fresh admission. Agent and System commands require claims-free contracts. Each Agent installation
retains its own private `pushIndex`. Its Chain checkpoint advances when
`admitFromServiceAgentNode` admits that position. Direct System calls enter
`executeDirectSystemCommand` without a producer position. Ordinary Actor producer submissions retain
nonempty Node/session identity, positive push positions and SQL pair uniqueness.
Recorded Chain-to-Chain retries resolve the source operation position and verify its frozen input against the admitted command. Node submissions carry their frozen producer binding and private push position. ServiceChain checks both against `nodeProducers` before a fresh append or retry acknowledgement.

- [`CommandSchema.ts:38-60`](../../../packages/core/src/contracts/CommandSchema.ts#L38-L60) — separates the required Actor Node tuple from flat claims-free Agent/System variants.
- [`CommandSchema.ts:166-170`](../../../packages/core/src/contracts/CommandSchema.ts#L166-L170) — composes only ordinary Actor/Agent/System variants for ordinary Service ingress.
- [`validateReleaseAdmission.ts:80-110`](../../../packages/system-worker/src/ownerOperations/validateReleaseAdmission.ts#L80-L110) — resolves the exact Actor/Agent/System grant, enforces claims-free non-Actor input and validates Actor claims beside submitted-version payload checks.
- [`admitServiceSocketCommand.ts:40-56`](../../../packages/system-worker/src/ServiceActorVersionChain/onMessage/admitServiceSocketCommand.ts#L40-L56) — binds Actor name/version, complete claims, owner, Node/session and selected contract version before forwarding to ServiceChain.
- [Agent callback interpreter](../../../packages/core/src/agent/runAgentWake.ts) — stages granted commands against selected data and freezes their inputs for durable delivery.
- [`ServiceAgentNodeRepo.ts:175-215`](../../../packages/agent-worker/src/ServiceAgentNodeRepo.ts#L175-L215) — stamps flat immutable Service/Agent identity without Actor/Node fields on frozen delivery before Chain admission.
- [`serviceChainDbConfig.ts:41-46`](../../../packages/system-worker/src/ServiceChain/serviceChainDbConfig.ts#L41-L46) — makes the non-null Node/push pair unique in retained admission history.

ServiceVersionRepo retains Actor-aware execution contract resolution, complete
claims interpretation and guards. Admission does not replace those execution
requirements or introduce asynchronous declaration lookup inside transactions.

- [`resolveServiceExecution.ts:45-76`](../../../packages/owner-release-worker/src/ServiceVersionRepo/utils/resolveServiceExecution.ts#L45-L76) — resolves the retained Actor, decodes claims, selects the execution contract and prepares its invocation.
- [`findServiceExecutionContract.ts`](../../../packages/system-worker/src/ServiceVersionRepo/utils/findServiceExecutionContract.ts) — looks up the addressed Service release’s Actor grant or ordinary contract.

## External continuation admission

The pinned ServiceVersionRepo records the external outcome, builds the ordinary
continuation, and persists its submission and any payload failure before calling
`admitExternalContinuation`. ServiceChain validates the parent position, release
and selected contract against its assignment, then admits the command under its
stable ID. Exact redelivery recovers the original index from its retained suffix
or published history. Different content under that ID returns a verified conflict.

- [Service continuation admission](../../../packages/system-worker/src/ServiceChain/admitExternalContinuation.ts)
- [Version repo execution and delivery](../../../packages/system-worker/src/externalOperations/invocationRunner.ts)

## Service retention and focused workflows

ServiceChain is bound to `{ systemId, serviceName }` and stores admitted input/`serviceIndex`, nullable first original `outcome` and complete pending deliveries. It owns no resource graph or retained evaluated-operation history/hash. `ServiceChain.admitFromServiceNode` verifies the binding before acknowledging a covered private push position. A gap reports the next expected position. For fresh positions it validates release admission, rechecks each producer checkpoint and commits all appends and checkpoint advances in one transaction. Fresh admission and retry at the latest position return `{ _tag: 'Admitted', id }`. Earlier covered positions return `{ _tag: 'AlreadyAdmitted' }`. The Actor socket returns the corresponding `pushIndex` with each reply. Flat provenance row codecs use SQL null for inactive fields and reconstruct canonical variants with those fields absent. Node/push uniqueness and producer continuity remain separate constraints.

- [`admitFromServiceNodeTx.ts:24-52`](../../../packages/system-worker/src/ServiceChain/admitFromServiceNode/admitFromServiceNodeTx.ts#L24-L41) — rechecks Node checkpoints, appends fresh commands, and returns the submitted positions.
- [`evaluatedServiceCommand.ts:114-174`](../../../packages/system-worker/src/ServiceVersionChain/evaluatedServiceCommand.ts#L114-L174) — restores concrete provenance branches while rejecting contradictory inactive columns.

The first original-outcome transaction compares complete immutable admitted input, requires finalized predecessor order, and freezes pending command/external work with `commands.outcome`. A repeated equal whole outcome returns before pending insertion; it cannot recreate settled delivery. ServiceVersionChain owns full evaluated-output equality. `ServiceChain.executeDirectSystemCommand` waits for the matched external continuations and their external descendants to be evaluated before returning the original command’s `outcome`.

- [`recordOriginalCommandOutcomeTx.ts:49-140`](../../../packages/system-worker/src/ServiceChain/recordOriginalCommandOutcomeTx.ts#L49-L140) — commits original outcome with complete pending output and treats equal original retries as no-ops.
- [`evaluateForegroundCommand`](../../../packages/system-worker/src/externalOperations/evaluateForegroundCommand.ts#L29-L45) — recursively evaluates each matched continuation and returns the parent outcome.

[serviceExecution](./serviceExecution.md) owns exact evaluation/time/history recovery, [SelectedViews](./SelectedViews.md) owns Actor/Agent publication and privacy, and [DeliveryAndRecovery](./DeliveryAndRecovery.md) owns request settlement, command delivery and subscriber recovery. The [pre-consolidation ServiceChain report](https://github.com/morgs32/zerospin/blob/79c1824b1a0353f770211851c0bfe1cc54d0ba46/packages/system-worker/src/ServiceChain/README.md) preserves dated Plans 196/219 evidence without making those fixtures current acceptance.
