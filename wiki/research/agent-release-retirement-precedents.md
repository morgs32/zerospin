# Can an author reactivate a retired Agent release?

November 28, 2026 · Design research for [MOR-532](https://linear.app/morganatwork/issue/MOR-532).

Permanent retirement is a sound author contract if each selected Agent version represents one continuous command-producing installation. Authors can retry initialization while that version remains selected. After replacement or removal, they can restore the old behavior by selecting a higher version with the earlier code. Registration determines when that distinction takes effect. [MOR-532](https://linear.app/morganatwork/issue/MOR-532)

## The failure that matters

Suppose the first installation of `serviceExpiry@2` sends producer position 1 and the request is delayed. Removal discards pending commands, wakes and producer progress in the Agent Node. If a later installation could reuse both `@2` and position 1, an admission check using only those fields could admit the delayed command and acknowledge the later installation's actual first command as already covered. Today the Agent Node increments the installation generation, and ServiceChain validates it before acknowledging a covered position. That already permits safe same-version reinstallation with a fresh generation. [Agent Node installation transaction](../../packages/agent-worker/src/runtime/makeAgentNodeRuntime.ts#L125) · [ServiceChain admission transaction](../../packages/system-worker/src/ServiceChain/admitServiceAgentCommandTx.ts#L62) · [ADR 029](../adrs/029-independent-agent-command-callbacks.md#decision)

## Primary-source comparisons

| System | What can return? | Relevance to Zerospin |
| --- | --- | --- |
| etcd | Removing a cluster member permanently removes its member ID. Adding a member is a new membership operation. [etcd runtime reconfiguration](https://etcd.io/docs/v3.6/op-guide/runtime-configuration/#remove-a-member) | Direct precedent for permanently retiring a participant's identity. The identity in etcd is a member ID. |
| Apache Kafka | A transactional producer can return under its stable transactional identity. A new producer epoch fences the previous producer instance. [Kafka KIP-98](https://cwiki.apache.org/confluence/spaces/KAFKA/pages/66854913/KIP-98+-+Exactly+Once+Delivery+and+Transactional+Messaging) | Closest precedent for Zerospin's existing generation check. The runtime can enforce separation even when authors reuse the same code. |
| Kubernetes | A Deployment rollback restores a previous Pod template. When it reuses an earlier ReplicaSet, the Deployment controller assigns the new revision number and retains its earlier revision numbers in an annotation. [Deployment rollback](https://kubernetes.io/docs/concepts/workloads/controllers/deployment/#rolling-back-a-deployment) · [Revision annotations](https://kubernetes.io/docs/reference/labels-annotations-taints/#deployment-kubernetes-io-revision-history) | Closest operational analogy for restoring old behavior under a higher revision. Kubernetes allocates the number for the operator. |
| Temporal | Worker Versioning explicitly supports rollback when a new Worker Deployment Version is broken. [Temporal Worker Versioning](https://temporal.io/changelog/worker-versioning-continue-as-new-worker-controller) | Authors can reasonably expect rollback from a worker deployment system. Temporal's routing feature addresses a different question from the identity of a producer sending delayed commands. |

## Design judgment

Keep permanent retirement if authors should be able to look at `serviceExpiry@2` and know all its deliveries belong to one uninterrupted selection. The cost is concrete. If registration selects `@2` and initialization fails, the author can retry `@2`, but restoring `@1` behavior requires registering `@3` even if `@2` never became ready. If exact-release rollback is the desired product behavior, the existing generation mechanism is a sound design for that contract. [MOR-532](https://linear.app/morganatwork/issue/MOR-532) · [Agent Node transaction](../../packages/agent-worker/src/runtime/makeAgentNodeRuntime.ts#L125)

Keep selection and admission enforcement in their respective owners. SystemRepo's proposed current hash supplies the durable selection for registration checks. A delayed delivery reaches ServiceChain, whose own admission transaction must validate producer authority. Registration and that admission occur in separate transactions. The catalog rule alone gives no proof that a delayed delivery, initialization, or removal crossing that interval is harmless. [MOR-532 handoff](../handoffs/MOR-532-handoff-agent-release-retirement.md) · [ServiceChain admission](../../packages/system-worker/src/ServiceChain/admitServiceAgentCommandTx.ts#L62)
