# Deployment catalog and Agent retirement

**Date** 2026-11-29  
**Focus** Carry the side conversation’s design recommendations into the main Worker compiler and deployment discussion. The reviewed flows are proposals. Verification covered source inspection only.

## Goal

Give Cloud and self-hosted deployment the same rules for registering an authored release, establishing readiness, and retiring an Agent. Keep hosting differences at installation and private routing.

## Done

1. **Self-hosted routing.** The recommendation is to keep direct owner and Agent bindings on `SystemWorker`. Adding `orders@2` still requires promoting a Worker version with bindings for both `orders@1` and `orders@2`. A separate private router with static bindings would move that deployment and add an RPC hop. Cloud’s proposed `InstanceDispatcher` can resolve a new installation by name through its dispatch namespace. [Current candidate configuration](../../packages/cli/src/deploy/utils/prepareSystemWorkerCandidate.ts) · [Cloud design](../../../cloud/README.md#cloud--cloudflare)
2. **Actual self-hosted change.** Today the promoted executable supplies the SystemSpec and pins to `acceptSystemSpec({ expectedVersionId })`. `SystemRepo` already commits the accepted spec and pins. The proposal passes the spec and verified pins to a private deployment RPC and uses the accepted catalog for serving decisions. A newly reachable Worker can therefore be verified before the catalog authorizes it. Self-hosted still verifies the serving bindings and accounts for Durable Object version assignment. [Acceptance RPC](../../packages/system-worker/src/SystemApi/acceptSystemSpec/acceptSystemSpec.ts) · [Catalog transaction](../../packages/system-worker/src/SystemRepo/registerSystemSpec/registerSystemSpecTx.ts) · [Version assignment](../../packages/cli/src/deploy/utils/awaitSystemRepoVersion.ts)
3. **The second Orders deploy.** Start with `orders@1` serving and `orders@2` declaring `rebuildFrom: 1`. After read-only preflight, publish and verify the new executable. Self-hosted promotes the direct bindings. Cloud prepares the namespace installation and reuses the Instance’s StableWorker. In both proposed paths, register the compatible spec and pin, enroll `orders@2` in `ServiceChain`, then await its `ServiceVersionRepo` through the enrollment’s inclusive `serviceIndex` before reporting readiness. Today self-hosted initialization walks registered Services and awaits startup. Service enrollment already records a rebuild boundary. [Current initialization](../../packages/system-worker/src/SystemRepo/initialize/initialize.ts) · [Current enrollment](../../packages/system-worker/src/ServiceChain/onRepoStartup/onRepoStartup.ts) · [Cloud registration sketch](../../../cloud/README.md#registration-on-either-deploy)
4. **Agent lifecycle proposal.** Give `SystemRepo` direct calls to the owner Chain for version selection or retirement and separate, versioned calls to `AggregateAgentNodeRepo` or `ServiceAgentNodeRepo` for installation or cleanup. The Chain transaction owns the per-instance admission cutoff. A repeated selection preserves `lastPushIndex`. This lets the Chain retire a version even while its AgentWorker is unreachable. The incumbent AgentWorker needs a cleanup method that works independently of the selected release. Retain its private route through cleanup acknowledgement and preserve routes used by declared observer releases. [Implemented retirement and review](MOR-532-handoff-agent-release-retirement.md) · [Projection routing](../research/agent-projection-history-delivery.md)

## Remaining

1. Trace an interrupted second Orders deploy between route promotion, catalog commit, enrollment and readiness. Specify how an older SystemWorker assignment handles a request for a newly accepted release until its binding is available. Exercise the original v1 client’s reads and writes after v2 becomes ready.
2. Trace Agent retirement with a lost acknowledgement, re-selection at a higher version, and concurrent Aggregate registration. Delayed cleanup must spare the newer installation. An old acknowledgement must resolve only its own pending work. A new Aggregate must receive the current selection whichever registration commits first.
3. Continue using the main chat’s [compiler handoff](2026-11-29-handoff-vite-plus-worker-build.md) for the Instance isolation and command identity decisions. Cloud’s local digest prototype ends at bundle receipt. The Agent lifecycle and catalog proposals concern subsequent installation.

## Suggested skills

1. Use `$grill-with-docs` to settle the remaining deployment semantics one decision at a time.
2. Use `$codebase-design` to test which durable records and private calls each failure case actually requires.

## Open decisions

1. Define the private registration request and which catalog reads become authoritative during self-hosted rollout. The Cloud sketch covers one Service addition. Validation of a whole-System change with several installations still needs a contract.
2. Choose how `SystemRepo` resumes unfinished Agent work across deployments. Per-installation records and bounded, resumable enumeration were discussed. Neither was selected. Decide what each deployer reports when the Chain has committed retirement and Node cleanup is still pending.
