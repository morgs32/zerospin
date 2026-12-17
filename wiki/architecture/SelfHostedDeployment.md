---
title: Self-hosted System deployment
updated: 2026-12-17
sources:
  - path: packages/cli/src/commands/deploy.tsx
    sha: 767135152cd7002ea399a9999195f2e19f84049b
    lines: 7-18
  - path: packages/cli/src/deploy/DeployWrangler.tsx
    sha: add350a9588898116733d6a5429d159a9de1a113
    lines: 16-25
  - path: packages/cli/src/deploy/deployWranglerFn.ts
    sha: a1f067e58b78dbcf795869be08d64e7d15e0e7a2
    lines: 75-363
  - path: packages/cli/src/deploy/utils/prepareOwnerReleaseBindings.ts
    sha: 9b3daca7cbd2de6a6fccd6e2e10b86fa066cf5df
    lines: 119-316
  - path: packages/cli/src/deploy/utils/prepareAgentWorker.ts
    sha: 3b997ae28586f9ae9fc2154d534d3c00f8c37f79
    lines: 241-337
  - path: packages/cli/src/deploy/utils/prepareSystemWorkerCandidate.ts
    sha: 0c691ab78a1f5251ab566fbcdeb4d1273bd871a7
    lines: 49-185
  - path: packages/cli/src/deploy/utils/stageSystemWorkerUpdate.ts
    sha: b0bbfbcf9e4f314d9ff03a32598ad2f1a907a690
    lines: 44-73
  - path: packages/cli/src/deploy/utils/awaitSystemRepoVersion.ts
    sha: 6fd999f1c9a61fccce71cc8b443853d41b9012b0
    lines: 16-41
  - path: packages/core/src/system/ownerReleaseDeployment.ts
    sha: 4f0d5f19c35d6283010279ab9df002bc2f0066c7
    lines: 70-79
  - path: packages/system-worker/src/SystemRepo/registerSystemSpec/registerSystemSpecTx.ts
    sha: e56dd8f3fba6f272f27ba8ceec4c5e571ca4d36b
    lines: 56-138
  - path: docs/content/handbook/versioning-and-deployment.md
    sha: 0ed8c22c0fbace2997eaae97557edbfc629adfe5
    lines: 26-29
  - path: packages/core/src/system/hashSystemSpec.ts
    sha: edf8d14ba5ddd35a27dc62683505c8089279a148
    lines: 41-47
---

# Self-hosted System deployment

**Self-hosted on Cloudflare** means the operator runs `zerospin deploy` and the System runs in the operator’s Cloudflare account. For a System **hosted on ZeroSpinner**, ZeroSpinner deploys and runs the System in its own Cloudflare account.

A System deployment coordinates one SystemWorker, one independent AgentWorker per Agent and one Worker for each Aggregate or Service release. A Cloudflare Worker version identifies an uploaded executable. An owner release identifies the Aggregate or Service name and its declared release version.

## Trigger

1. Running `zerospin deploy` renders `DeployWrangler`, which starts the deployment.
   - [`deploy.tsx:7-18`](../../packages/cli/src/commands/deploy.tsx#L7-L18) — mounts the deploy component.
   - [`DeployWrangler.tsx:16-25`](../../packages/cli/src/deploy/DeployWrangler.tsx#L16-L25) — runs the deploy Effect.
2. On first deploy the CLI uploads or recovers the bootstrap SystemWorker. Both first deploy and redeploy then verify the serving System before preparing a candidate.
   - [`deployWranglerFn.ts:75-78`](../../packages/cli/src/deploy/deployWranglerFn.ts#L75-L78) — resolves the deployment account and scopes the local deployment records to it.
   - [`deployWranglerFn.ts:137-152`](../../packages/cli/src/deploy/deployWranglerFn.ts#L137-L152) — selects the initial upload or observed deployment and passes it to verification.

## Worker publication and activation

```mermaid
sequenceDiagram
    participant deployWranglerFn
    participant prepareSystemWorkerCandidate
    participant owners
    participant worker
    participant agent
    participant systemApi
    deployWranglerFn->>prepareSystemWorkerCandidate: prepareSystemWorkerCandidate(...)
    prepareSystemWorkerCandidate->>owners: owners.publishOwnerReleases()
    loop Each Agent requiring deployment
        prepareSystemWorkerCandidate->>worker: worker.stage(...)
    end
    prepareSystemWorkerCandidate-->>deployWranglerFn: prepared candidate configuration and Agent activation
    deployWranglerFn->>deployWranglerFn: stageSystemWorkerUpdate(...)
    deployWranglerFn->>deployWranglerFn: promoteSystemWorkerUpdate(...)
    deployWranglerFn->>deployWranglerFn: verifySystemWorkerCandidate(...)
    deployWranglerFn->>systemApi: systemApi.acceptSystemSpec(...)
    deployWranglerFn->>deployWranglerFn: awaitSystemRepoVersion(...)
    loop Each staged AgentWorker
        deployWranglerFn->>agent: agent.activate
    end
    deployWranglerFn->>systemApi: systemApi.initialize(...)
    systemApi-->>deployWranglerFn: All affected Chains acknowledged activation or removal
```

## Annotated workflow steps

1. Prepare the candidate against the serving deployment.
   - [`deployWranglerFn.ts:239-244`](../../packages/cli/src/deploy/deployWranglerFn.ts#L239-L244) — passes the verified serving deployment into preparation.
2. Node projects each registered release with `makeReleaseSpec(release)`. Each owner bundle imports the authored release. Its platform binding supplies the scalar catalog hash for Repo registration. Before uploading a new owner, persist the expected projection with the tagged upload intent. After upload, call `getOwnerReleaseDeclaration()` on the deployed owner, verify that the answering Worker matches the provider version and expected release, and compare its Workerd projection with the persisted Node value. On a lost reply, reconcile the tagged version and retry the comparison against its original expectation. Existing accepted releases, including retired executors with outstanding work, verify their exact executing pin through `getOwnerReleaseIdentity()`.
   - [`prepareOwnerReleaseBindings.ts:119-302`](../../packages/cli/src/deploy/utils/prepareOwnerReleaseBindings.ts#L119-L302) — verifies the responder, compares its declaration with the upload record, and confirms the serving deployment before returning the pin.
3. Compare each selected Agent with the incumbent returned by SystemRepo preflight. For each newly selected version, the CLI imports that Agent and its exact owner release, compiles the pair with Vite+, and stages the emitted JavaScript with Wrangler bundling disabled. The removal deployment keeps the previous namespace bindings so a removed Node can wake and stop. Its stable script name includes the Instance ID, System name, owner family, owner name and Agent name.
   - [`prepareAgentWorker.ts:283-313`](../../packages/cli/src/deploy/utils/prepareAgentWorker.ts#L283-L313) — writes the bindings, uploads the version and verifies its namespaces.
4. Return the prepared deployment to the CLI.
   - [`prepareSystemWorkerCandidate.ts:120-125`](../../packages/cli/src/deploy/utils/prepareSystemWorkerCandidate.ts#L120-L125) — combines retained and newly published owner pins for the SystemWorker manifest.
   - [`prepareSystemWorkerCandidate.ts:178-185`](../../packages/cli/src/deploy/utils/prepareSystemWorkerCandidate.ts#L178-L185) — returns the staged Agents, namespace identities and owner pins.
5. Upload the SystemWorker candidate and stage it at zero traffic.
   - [`stageSystemWorkerUpdate.ts:44-73`](../../packages/cli/src/deploy/utils/stageSystemWorkerUpdate.ts#L44-L73) — uploads a tagged version and assigns all serving traffic to the incumbent.
6. Record the compiled SystemSpec hash, owner pins and each staged AgentWorker’s script name, version and prior deployment ID with the promotion intent, then promote the SystemWorker to serving traffic.
   - [`promoteSystemWorkerUpdate.ts:48-54`](../../packages/cli/src/deploy/utils/promoteSystemWorkerUpdate.ts#L48-L54) — writes a tagged 100%-traffic deployment through the saved intent.
7. Reach the promoted SystemWorker through its ordinary Wrangler service binding. Verify the answering version, loaded SystemSpec and actual owner bindings. Each executor reports its identity through `getOwnerReleaseIdentity()`.
   - [`verifySystemWorkerCandidate.ts:64-111`](../../packages/cli/src/deploy/utils/verifySystemWorkerCandidate.ts#L64-L111) — checks the answering version and compares its owner bindings against the compiled pins.
8. Accept the catalog and record the installations and retirements covered by this selection.
   - [`registerSystemSpecTx.ts:120-138`](../../packages/system-worker/src/SystemRepo/registerSystemSpec/registerSystemSpecTx.ts#L120-L138) — records the affected Agents alongside the new current hash.
9. Wait for SystemRepo to execute the promoted version.
   - [`awaitSystemRepoVersion.ts:16-41`](../../packages/cli/src/deploy/utils/awaitSystemRepoVersion.ts#L16-L41) — polls SystemRepo until its version matches the candidate.
10. Activate each staged AgentWorker executable. Its Cloudflare deployment ID identifies the serving code.
    - [`prepareAgentWorker.ts:314-337`](../../packages/cli/src/deploy/utils/prepareAgentWorker.ts#L314-L337) — checks the incumbent before assigning traffic to the saved version.
11. Initialize the selected Agents. Each installing Node commits its snapshot before asking its own Chain to activate the version. An unchanged Agent keeps its checkpoint. For removal, SystemRepo retires the last selected version directly on each affected Chain.
    - [`deployWranglerFn.ts:283-302`](../../packages/cli/src/deploy/deployWranglerFn.ts#L283-L302) — waits for `SystemApi.initialize` after switching the AgentWorker executables.
12. Deployment requires every affected Chain’s acknowledgement. A failed installation blocks success. A removed Node can stop later, and [exact subscription cleanup](./server/AgentExecution.md#initialization-and-replacement) can continue after promotion.
    - [`initialize.ts:34-43`](../../packages/system-worker/src/SystemApi/initialize/initialize.ts#L34-L43) — surfaces retained Agent failures from SystemRepo.
    - [`deployWranglerFn.ts:343-363`](../../packages/cli/src/deploy/deployWranglerFn.ts#L343-L363) — clears the promotion record and reports the verified deployment after initialization and ingress checks.

The promoted Worker can receive traffic during verification. After interruption, rerunning the CLI from the same declaration checks the saved promotion against Cloudflare, reverifies the serving Worker and pending owner pins, and resumes acceptance, per-script activation and initialization. Recovery uses the local promotion record in the deploying checkout. Preserve that record and finish any interrupted promotion before starting a deployment from another checkout.

## Shipping a framework fix

A fix bundled into an owner Worker requires a new release for each affected Aggregate or Service. For example, declaring Shopping version 2 gives it a distinct Worker name. Commands addressed to Shopping version 1 still execute on its pinned executable.

- [`ownerReleaseDeployment.ts:70-79`](../../packages/core/src/system/ownerReleaseDeployment.ts#L70-L79) — derives the Worker name from the SystemWorker name and the owner family, name and release version.
- [`registerSystemSpecTx.ts:56-89`](../../packages/system-worker/src/SystemRepo/registerSystemSpec/registerSystemSpecTx.ts#L56-L89) — rejects a replacement pin for an accepted owner release.
- [`versioning-and-deployment.md:26-29`](../../docs/content/handbook/versioning-and-deployment.md#L26-L29) — ties original execution to the exact release binding.

SystemWorker is staged on redeploy. The SystemSpec hash covers portable declarations. To roll a runtime change into an existing AgentWorker, select a new Agent release for that Agent. The neighboring Agents continue serving their existing deployments.

- [`prepareAgentWorker.ts:241-251`](../../packages/cli/src/deploy/utils/prepareAgentWorker.ts#L241-L251) — invokes Wrangler versions upload for a staged Agent version.
- [`stageSystemWorkerUpdate.ts:44-56`](../../packages/cli/src/deploy/utils/stageSystemWorkerUpdate.ts#L44-L56) — invokes Wrangler versions upload for the SystemWorker candidate.
- [`hashSystemSpec.ts:41-47`](../../packages/core/src/system/hashSystemSpec.ts#L41-L47) — hashes the canonical JSON of the spec body.
- [`registerSystemSpecTx.ts:82-90`](../../packages/system-worker/src/SystemRepo/registerSystemSpec/registerSystemSpecTx.ts#L82-L90) — skips a duplicate write when the selection is unchanged.
