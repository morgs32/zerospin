---
title: Self-hosted System deployment
updated: 2026-11-29
sources:
  - path: packages/cli/src/commands/deploy.tsx
    sha: 767135152cd7002ea399a9999195f2e19f84049b
    lines: 7-18
  - path: packages/cli/src/deploy/DeployWrangler.tsx
    sha: add350a9588898116733d6a5429d159a9de1a113
    lines: 16-25
  - path: packages/cli/src/deploy/deployWranglerFn.ts
    sha: a1f067e58b78dbcf795869be08d64e7d15e0e7a2
    lines: 75-356
  - path: packages/cli/src/deploy/utils/prepareOwnerReleaseBindings.ts
    sha: eb902fc383bef66d58b26a5444bb6b16d0e25d6e
    lines: 119-316
  - path: packages/cli/src/deploy/utils/prepareAgentWorker.ts
    sha: 9c2f24d2a10237d0557d4579a0f003e6a78d60c1
    lines: 223-351
  - path: packages/cli/src/deploy/utils/prepareSystemWorkerCandidate.ts
    sha: 1d8f893ac054377ef234885fbfa376dbc3bc3955
    lines: 49-184
  - path: packages/cli/src/deploy/utils/stageSystemWorkerUpdate.ts
    sha: b0bbfbcf9e4f314d9ff03a32598ad2f1a907a690
    lines: 44-73
  - path: packages/cli/src/deploy/utils/awaitSystemRepoVersion.ts
    sha: 026a6fdc44ce4ec79c26662f77650744c7eb7829
    lines: 16-41
  - path: packages/core/src/system/ownerReleaseDeployment.ts
    sha: 4b4dc33e2a37ae00171049afbadf00e28ad52de6
    lines: 38-59
  - path: packages/system-worker/src/SystemRepo/registerSystemSpec/registerSystemSpecTx.ts
    sha: 0bcdf11cdf8d7e55b495efdb371431b6208ed063
    lines: 56-98
  - path: docs/content/handbook/versioning-and-deployment.md
    sha: f4416934be2feb904c95f2308c336e43df95124f
    lines: 25-28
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
    participant agentWorker
    participant agent
    participant systemApi
    deployWranglerFn->>prepareSystemWorkerCandidate: prepareSystemWorkerCandidate(...)
    prepareSystemWorkerCandidate->>owners: owners.publishOwnerReleases()
    loop Each Agent requiring deployment
        prepareSystemWorkerCandidate->>agentWorker: stage AgentWorker version
    end
    prepareSystemWorkerCandidate-->>deployWranglerFn: prepared candidate configuration and Agent activation
    deployWranglerFn->>deployWranglerFn: stageSystemWorkerUpdate(...)
    deployWranglerFn->>deployWranglerFn: promoteSystemWorkerUpdate(...)
    deployWranglerFn->>systemApi: Verify serving version, SystemSpec, and owner RPC identities
    deployWranglerFn->>systemApi: systemApi.acceptSystemSpec({ expectedVersionId })
    deployWranglerFn->>deployWranglerFn: awaitSystemRepoVersion(...)
    loop Each staged AgentWorker
        deployWranglerFn->>agent: activate saved version
    end
    deployWranglerFn->>systemApi: initialize()
```

## Annotated workflow steps

1. Prepare the candidate against the serving deployment.
   - [`deployWranglerFn.ts:239-244`](../../packages/cli/src/deploy/deployWranglerFn.ts#L239-L244) — passes the verified serving deployment into preparation.
2. Node projects each registered release with `makeReleaseSpec(release)`. Each owner bundle imports the authored release. Its platform binding supplies the scalar catalog hash for Repo registration. Before uploading a new owner, persist the expected projection with the tagged upload intent. After upload, call `getOwnerReleaseDeclaration()` on the deployed owner, verify that the answering Worker matches the provider version and expected release, and compare its Workerd projection with the persisted Node value. On a lost reply, reconcile the tagged version and retry the comparison against its original expectation. Existing accepted releases, including retired executors with outstanding work, verify their exact executing pin through `getOwnerReleaseIdentity()`.
   - [`prepareOwnerReleaseBindings.ts:119-302`](../../packages/cli/src/deploy/utils/prepareOwnerReleaseBindings.ts#L119-L302) verifies the responder, compares its declaration with the upload record, and confirms the serving deployment before returning the pin.
3. Compare each selected Agent with the incumbent returned by SystemRepo preflight. For each newly selected version, the CLI imports that Agent and its exact owner release, compiles the pair with Vite+, and stages the emitted JavaScript with Wrangler bundling disabled. The removal deployment keeps the previous namespace bindings so SystemRepo can stop registered Nodes. Its stable script name includes the Instance ID, System name, owner family, owner name and Agent name.
   - [`prepareAgentWorker.ts:278-304`](../../packages/cli/src/deploy/utils/prepareAgentWorker.ts#L278-L304) — writes the bindings, uploads the version and verifies its namespaces.
4. Return the prepared deployment to the CLI.
   - [`prepareSystemWorkerCandidate.ts:120-125`](../../packages/cli/src/deploy/utils/prepareSystemWorkerCandidate.ts#L120-L125) — combines retained and newly published owner pins for the SystemWorker manifest.
   - [`prepareSystemWorkerCandidate.ts:177`](../../packages/cli/src/deploy/utils/prepareSystemWorkerCandidate.ts#L177) — returns the prepared owners, staged Agents and owner pins.
5. Upload the SystemWorker candidate and stage it at zero traffic.
   - [`stageSystemWorkerUpdate.ts:44-73`](../../packages/cli/src/deploy/utils/stageSystemWorkerUpdate.ts#L44-L73) — uploads a tagged version and assigns all serving traffic to the incumbent.
6. Record the compiled SystemSpec hash, owner pins and each staged AgentWorker’s script name, version and prior deployment ID with the promotion intent, then promote the SystemWorker to serving traffic.
   - [`promoteSystemWorkerUpdate.ts`](../../packages/cli/src/deploy/utils/promoteSystemWorkerUpdate.ts) writes a tagged 100%-traffic deployment through the saved intent.
7. Reach the promoted SystemWorker through its ordinary Wrangler service binding. Verify the answering version, loaded SystemSpec and actual owner bindings. Each executor reports its identity through `getOwnerReleaseIdentity()`.
   - [`verifySystemWorkerCandidate.ts`](../../packages/cli/src/deploy/utils/verifySystemWorkerCandidate.ts) checks the answering Worker and compares its runtime owner bindings against the compiled pins.
8. Call `SystemApi.acceptSystemSpec({ expectedVersionId })` and wait until SystemRepo executes the promoted version.
   - [`awaitSystemRepoVersion.ts`](../../packages/cli/src/deploy/utils/awaitSystemRepoVersion.ts) polls until the executing SystemRepo version matches the promoted Worker.
9. Activate each staged AgentWorker, then initialize the System. SystemRepo waits for the affected owner Chains to retire old producers and for each covered Node to record its installation. Each Node installs its verified snapshot before running. For a removal, SystemRepo keeps the previous namespace reachable until the Node records its stopped version and clears pending wakes. A cold removed Node checks its executable against the accepted catalog and resumes its stop.
   - [`deployWranglerFn.ts`](../../packages/cli/src/deploy/deployWranglerFn.ts) completes Agent activation and initialization before clearing the promotion record.

The promoted Worker can receive traffic during verification. After interruption, rerunning the CLI from the same declaration checks the saved promotion against Cloudflare, reverifies the serving Worker and pending owner pins, and resumes acceptance, per-script activation and initialization. Recovery uses the local promotion record in the deploying checkout. Preserve that record and finish any interrupted promotion before starting a deployment from another checkout.

## Shipping a framework fix

A fix bundled into an owner Worker requires a new release for each affected Aggregate or Service. For example, declaring Shopping version 2 gives it a distinct Worker name. Commands addressed to Shopping version 1 still execute on its pinned executable.

- [`ownerReleaseDeployment.ts:38-59`](../../packages/core/src/system/ownerReleaseDeployment.ts#L38-L59) — derives the Worker name from the SystemWorker name and the owner family, name and release version.
- [`registerSystemSpecTx.ts:56-89`](../../packages/system-worker/src/SystemRepo/registerSystemSpec/registerSystemSpecTx.ts#L56-L89) — rejects a replacement pin for an accepted owner release.
- [`versioning-and-deployment.md:25-28`](../../docs/content/handbook/versioning-and-deployment.md#L25-L28) — ties original execution to the exact release binding.

SystemWorker is staged on redeploy. The SystemSpec hash covers portable declarations. To roll a runtime change into an existing AgentWorker, select a new Agent release for that Agent. The neighboring Agents continue serving their existing deployments.

- [`prepareAgentWorker.ts:223-233`](../../packages/cli/src/deploy/utils/prepareAgentWorker.ts#L223-L233) — invokes Wrangler versions upload for a staged Agent version.
- [`stageSystemWorkerUpdate.ts:44-56`](../../packages/cli/src/deploy/utils/stageSystemWorkerUpdate.ts#L44-L56) — invokes Wrangler versions upload for the SystemWorker candidate.
- [`hashSystemSpec.ts:41-47`](../../packages/core/src/system/hashSystemSpec.ts#L41-L47) — hashes the canonical JSON of the spec body.
- [`registerSystemSpecTx.ts:89-98`](../../packages/system-worker/src/SystemRepo/registerSystemSpec/registerSystemSpecTx.ts#L89-L98) — returns before writing another snapshot when the spec was already accepted.
