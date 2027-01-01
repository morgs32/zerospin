---
title: Develop and deploy a System
description: Build matching workspace packages, configure local and production workers, and respect immutable declarations and storage cutovers.
order: 11
---

Use [`zerospin cloud deploy`](#deploy-to-a-cloud-instance) for a hosted Instance.
Run [`zerospin deploy`](#deploy-the-backend-then-connect-the-frontend) to host
the System in your own Cloudflare account.

## Prerequisites

Use Node 24 or newer and the repository's pnpm version. Your backend project needs current workspace CLI/SDK dependencies, Wrangler, and a `zerospin.config.ts`. Self-hosting also requires a Cloudflare account with Worker and Durable Object access and Wrangler authentication for that account.

The CLI works from the project directory so it can load that project's config and environment. Prefer the configured Nx commands from the workspace root; they also build dependency libraries. Do not launch a backend from an unrelated working directory and expect it to find your config.

For direct CLI calls, run the project-installed executable from the backend project directory, for example `pnpm exec zerospin dev`. A globally linked CLI can resolve a separate copy of `@zerospin/core` and fail to validate the project's config.

## Choose a Cloudflare account and System name

For self-hosting, authenticate Wrangler on the laptop you will deploy from. Set
`CLOUDFLARE_ACCOUNT_ID` when the credentials can access multiple accounts.
Set `ZEROSPIN_INSTANCE_ID` in each deployment environment. Keep that ID stable
for redeploys and assign a different ID to each Instance. Shopping staging uses
`abc123`, so its SystemWorker is `abc123--shopping-zerospin`. The CLI derives
owner release script names and local deployment records from that name.
Keep the account, Instance ID, authored System name, and keys
together in the environment’s deployment configuration.

## Define the project configuration

Tic Tac Toe's real configuration is:

```ts title="examples/tic-tac-toe/zerospin.config.ts"
import { makeConfig } from '@zerospin/core/system/make/makeConfig';
import { system } from './src/system';

export default makeConfig({
  system,
});
```

The System registers owner releases. Each Instance has a persistent SystemRepo namespace. SystemWorker opens its catalog with `SYSTEM_REPO.getByName("system")`. Each Aggregate or Service release declares its backend Effect dependencies in its own `layer`. Import each release by name in the System declaration module. The CLI matches the registered release to that import before building its Wrangler artifact. Existing deployed versions retain their original executables.

Use `makeConfig({ ..., wrangler: { r2_buckets: [{ binding: 'BUCKET',
bucket_name: 'attachments' }] } })` to add native Wrangler configuration to
the authored release Workers and `AgentWorker` in development and self-hosted deployments.
Supported fields are
`r2_buckets`, `send_email`, `kv_namespaces`, `d1_databases`, `services`,
`vars`. Zerospin reports unsupported fields and conflicts with generated or
telemetry binding names. Configure routes, custom domains, and Worker URL
settings through Cloudflare.
Keep secrets in your local environment or Cloudflare secrets. Restart
`zerospin dev` after editing application Wrangler fields.

## Deploy to a Cloud Instance

Register your authored System name in the Cloud dashboard and create an Instance.
Set `ZEROSPIN_SECRET_KEY` to the secret issued for that Instance. From the
directory containing `zerospin.config.ts`, run `pnpm exec zerospin cloud deploy`.

The CLI uses `https://api.zerospin.dev` by default. To run Cloud locally, set
`CLOUD_SYSTEM_SECRET_KEY` and `ZEROSPIN_SYSTEM_URL` in the Cloud API app's
server environment to Cloud's own administrative key and System gateway.
Start Cloud with `pnpm dev` in the Cloud repository. In Shopping, use the
local Instance secret, point `ZEROSPIN_API_URL` at the local Cloud API and
trust the certificate authority printed by Portless.

```sh
NODE_EXTRA_CA_CERTS="$HOME/.portless/ca.pem" ZEROSPIN_API_URL=https://api.zerospin.localhost pnpm exec zerospin cloud deploy
```

The CLI compiles every declared Aggregate and Service release and each selected
Agent with its exact owner release. Cloud accepts bundle format 3 and verifies the Instance secret and registered System name. Before storing
the bundle, Cloud checks the full submission against the installed Workers
and accepted releases. Cloud creates only missing Workers.

- Keep previously accepted builds reproducible, including after dependency or
  compiler changes. Give a changed executable a new owner release version.
- You can add an Agent. Keep each installed Agent's selection, owner binding and
  executable unchanged. Cloud rejects replacement and removal.
- If the CLI reports a version mismatch, upgrade the component named in the
  error. Cloud leaves an incompatible Instance runtime in place.

Each invocation creates one attempt ID. The CLI retries a lost submission reply
once with the same ID and bytes. After acceptance, it reads progress at
`GET /deploy/<attemptId>` with the Instance secret. Cloud continues accepted
work independently. The CLI waits without a default timeout. Interrupting the
wait prints the attempt ID and exits nonzero.

**Exit 0 means the requested deployment is serving.** Cloud waits for owner
initialization and for the affected Chains to acknowledge Agent activation
after snapshot installation. The CLI checks the submitted SHA-256 digest and
compares the activated or reused deployment ID with the current serving ID.
It prints that ID on success. The command exits nonzero if the attempt failed,
was superseded or is no longer serving when the CLI checks the result.

## Use the existing workspace checks

From the repository root:

```sh
pnpm nx run tic-tac-toe:ts
pnpm nx run tic-tac-toe:lint
pnpm nx run tic-tac-toe:build
pnpm nx run shopping:ts
pnpm nx run shopping:lint
pnpm nx run shopping:build
```

These are the examples' actual package tasks, and Nx builds the required workspace libraries. Shopping also defines `tsc:typecheck` for its package script. Compiling a frontend does not verify delivery or authorization: your application should verify those at contract/SQLite/Workerd seams.

## Run locally with matching endpoints

Run the chosen example's backend and app in separate terminals. Tic Tac Toe's
backend defaults to port `12003`. Portless serves the app at
`https://tic-tac-toe.zerospin.localhost`.

```sh
pnpm nx run tic-tac-toe:zerospin:dev
pnpm nx run tic-tac-toe:dev
```

Shopping's backend defaults to port `12002`. Portless serves the app at
`https://shopping.zerospin.localhost`. The app requires
`VITE_ZEROSPIN_SYSTEM_URL` pointing to the local backend and a matching
`VITE_ZEROSPIN_PUBLISHABLE_KEY`. Configure the Shopping Clerk development
application before signing in. `ZEROSPIN_PORT` changes the example backend
port. An explicit CLI `--port` takes precedence.

```sh
pnpm nx run shopping:zerospin:dev
pnpm nx run shopping:dev
```

`zerospin dev` builds `SystemWorker`, the registered Aggregate and Service
release Workers, and `AgentWorker` from the checkout and runs them in one
local Workerd session. `SystemWorker` owns the gateway, catalog, and root
Chains. The release Workers host their own Repos and Actor projections.
`AgentWorker` owns one AgentRepo per named installation. `zerospin deploy`
publishes versions and promotes traffic in Cloudflare.

On restart, the CLI checks a copy of the SystemRepo catalog to recover the
accepted release Worker versions. Once those Workers are bound, SystemRepo
checks the registered Repos in the selected history before accepting the
SystemSpec. Incompatible storage stops startup.

State defaults to `.wrangler/zerospin/dev-worker/<encoded-System-name>`. An empty
`--state-dir` starts a separate history and preserves the previous storage and
bundles. An explicit clean can replace a recorded older Worker layout after the
CLI verifies the System and its history ancestry. With application R2
bindings, `--shared-r2` accepts the other Workers' Wrangler `--persist-to`
directory. [CLI reference](/reference/cli#local-backend)

Wait for accepted System and successful initialization before using it. A Worker root page is not the application's readiness screen; inspect CLI diagnostics and the expected application endpoint/session behavior.

## Name environment values by audience

| Environment value                                           | Where it belongs                                                |
| ----------------------------------------------------------- | --------------------------------------------------------------- |
| `VITE_ZEROSPIN_SYSTEM_URL`, `VITE_ZEROSPIN_PUBLISHABLE_KEY` | Vite browser build, addressing the deployed/local System        |
| `ZEROSPIN_SYSTEM_URL`                                       | CLI tooling and trusted app-worker backend calls                |
| `ZEROSPIN_PUBLISHABLE_KEY`                                  | Backend deployment configuration; public browser key must match |
| `ZEROSPIN_SECRET_KEY`                                       | Backend deployment/tooling/trusted app server only              |
| `CLERK_JWT_KEY`, `CLERK_AUTHORIZED_PARTIES`                 | Shopping backend/app worker verification only                   |

For local development, `zerospin dev` uses the publishable key `pk_dev` and the secret key `sk_dev`. Use `pk_dev` in the browser and `sk_dev` for trusted local calls. Use the deployment’s own keys for hosted environments. See [Run a named seed program](/reference/cli#run-a-named-seed-program) for local seed configuration.

Next applications must supply their own browser-public environment wiring; `import.meta.env` is the Vite example's mechanism. Do not expose secret-key or provider values using a browser-public prefix.

## Deploy the backend, then connect the frontend

If a framework upgrade changes fixed storage or compatibility is unknown,
[inspect the affected storage](#inspect-storage-before-a-framework-rollout)
before staging the backend. For an authored release on compatible storage,
follow the [replay and retirement checks](/handbook/versioning-and-deployment#adopt-and-retire-a-release).

Run one `zerospin deploy` at a time from the backend project's working
directory on your laptop:

```sh
pnpm exec zerospin deploy
```

For Shopping staging, load the account, keys and Instance ID from the deployment environment. For example, if these values are kept in the project’s private `.env.staging.local` file:

```sh
(set -a && . ./.env.staging.local && pnpm exec zerospin deploy)
```

The deployment loader reads `.env.local`, then `.env`, for `ZEROSPIN_PUBLISHABLE_KEY` and `ZEROSPIN_SECRET_KEY`. If they are missing, it returns newly generated production keys and the environment-file path. Save those values securely in that project and rerun; generation alone is not deployment success.

On the first deploy, the CLI uploads an ingress-closed System Worker once
Cloudflare confirms that the Worker is absent. The CLI verifies the serving
version and System identity before publishing dependencies. On redeploy, it
verifies the existing Worker and starts from its serving deployment.

The CLI checks the candidate declarations and namespace bindings against
retained state before publishing. It uploads missing owner releases and
prepares each added, replaced or removed Agent independently. Compatible redeploys reuse the root Chain, SystemRepo,
and AgentRepo namespaces. The CLI stages the SystemWorker candidate at 0% while the incumbent continues serving.

The CLI verifies the staged deployment and promotes the SystemWorker to 100%.
It verifies the promoted version and owner bindings, then calls
`SystemApi.acceptSystemSpec`. After SystemRepo executes that version, the CLI
activates each staged AgentWorker and calls `SystemApi.initialize()`. The CLI opens ingress after initialization
on the first deploy and reports **Live**.

If the initial upload response is lost, rerun from the same project and
laptop. The CLI checks the serving version for the recorded run's tag before
resuming. If the outcome is still unresolved, the CLI reports that the upload
is pending. Save the run ID and use the terminal milestones and Worker version
IDs to locate failures after subsequent steps.

Configure your frontend API URL and public key to that exact System, build it, and deploy it through the application's host. Shopping's separate `deploy:app` task deploys its built app worker. QRK, Red Rope Parking, and Stackshirts each have their own application deployment responsibility; deploying Zerospin does not publish their frontend or migrate their source.

## Inspect storage before a framework rollout

Run this read-only preflight when the deployed-to-candidate framework upgrade
changes fixed storage or its compatibility is unknown.

1. **Identify the exact upgrade.** Read the executing Worker version with the
   authenticated `getExecutingWorkerVersion` RPC and match it to the deployed
   SDK artifact. Compare that artifact and the candidate, including intervening
   release notes. Check changes to SQL, migration ledgers, and serialized
   records such as `SystemRepo.acceptedSystemSpecs.spec`.
2. **Inspect the affected storage.** List the live namespace bindings and
   registered Repos. The authenticated System API exposes
   `getRepoRegistrations` and `getRepoTableRows`. A zero registration count
   describes the catalog. To establish whether a namespace has objects, list
   them by namespace ID and follow pagination to completion. An existing
   object with zero domain rows can still have an incompatible schema. Check
   physical schema and ledger compatibility separately, and validate retained
   accepted specs with the candidate schema. Record which immutable
   declaration facts must survive. Treat inaccessible or incomplete evidence
   as unknown and report counts and compatibility without credentials or
   stored contents. [Cloudflare object listing](https://developers.cloudflare.com/api/resources/durable_objects/subresources/namespaces/subresources/objects/methods/list/)
3. **Scope the rollout to the evidence.** With compatible storage, keep the
   existing Worker, `systemId`, and namespace bindings. An affected namespace
   with no objects can provision compatible storage on first use in place.
   If only the catalog is incompatible, scope the compatibility decision to
   SystemRepo and preserve accepted declaration provenance. If affected owner
   objects have incompatible storage, establish an approved, supported
   migration and rehearse it against representative retained history before
   rollout. Report incompatible or unknown storage as a blocker when no
   supported path is established. Treat System ID changes, namespace
   replacement, and any reset as separate decisions. A reset requires explicit
   authorization. Check browser Node compatibility separately.
   [Browser storage upgrades](/reference/browser#connected-browser-storage-upgrades)

### Check continuation history

The SystemRepo catalog and each owner's fixed storage must agree on the
continuation format. Check the retained `SystemSpec` for the exact
`continues` binding and input schemas, including operations on extensions.
Both Chains use `commandOperationOutbox` with `parentCommandId`, a nullable
`continuation` reference and a nullable `destinationOutcome`. The latter
holds the original command outcome or `AdmissionRefused`.

The VersionRepo's `externalInvocations` stores `assignment.payload` and
nullable `externalOutcome` separately. When a continuation submission exists,
`submission.command.payload` encodes the frozen `{ payload, outcome }` pair.
Check that format in pending submissions and retained continuation commands.
Both forms of continuation use `origin: 'continuation'` and retain `sourceIndex` and `operationIndex` in the
admitted child. Delivery checks the parent command ID against the retained
source before appending the child with its own ID and position.

The SystemWorker requires the fixed layout
`aggregate-recovery-v2-flat-outcome-v1-selection-v1-continuation-v1-origin-v1-private-subscription-v2-resolution-v2-outcome-columns-v1`. For a
retained catalog on the preceding layout, `SystemRepo` reports
`system-worker-storage-layout-incompatible` before activation. This check also
covers a retained release that can still open its first Chain. Verify the
physical layouts as part of preflight. A command row with a separate
`kind` column belongs to the previous layout. Standalone Native Systems
require catalog version 3 even before the first Aggregate is registered.
Connected Nodes keep pending submissions in their existing normalized rows.
The Chain assigns the origin on admission.

Keep the serving Worker and its storage intact on rejection. The cutover
requires empty affected fixed storage. A reset requires explicit authorization.

### Check Actor and Agent storage

Both Actor projection outboxes store the recipient separately from
`disposition`, the JSON payload in `result` and the millisecond timestamp
in `finalizedAt`. Actor Chains and their Archives retain these three columns
in `commandResolutions`. A selected row without a private resolution has no
recipient or outcome. Preflight checks these physical layouts before activation.

Check the retained Actor declarations for publisher opt-in and each subscription
key against the publishing Actor’s name. Check that each consuming release uses
the original exposed model names. A retained alias or prefixed model name is
incompatible with these declarations. Check the private subscription contracts
and row codecs for the exact publisher pin, exposed models and publisher
timestamps. Before staging and again before promotion, the CLI requires
`SystemRepo.preflightDeployment` to verify retained SystemSpecs, including
releases omitted from the current SystemSpec. An empty catalog has no
declarations to check.

If the serving Worker cannot verify the retained subscriptions or Aggregate
branch checkpoints, keep it serving. Inspecting Repo tables can start a cold
Repo and write storage markers, so the CLI requires the read-only preflight
result. Missing proof alone does not establish a need for a reset.

Inspect the selection queue on each source VersionRepo.
A queue without the captured baseline cannot reproduce the initial delivery
after the source advances. Keep incompatible storage in place and use empty
affected storage for this cutover.

Check `nodePushes` in `AggregateVersionArchive`, `nodePushArchives` in
`AggregateVersionChain` and the live selection index in `AggregateActorVersionRepo`.
The `aggregate-recovery-v1` layout contains extra tables for looking up submissions
by Actor identity. The earlier `actor-chain-v1` layout lacks the Node lookups
and used the selection index only during enrollment. A retained projection from
that layout has no entries for rows already in view.

Check for `AggregateActorChain`, `ServiceActorChain` and their Archives.
Each owner Chain needs durable pending deliveries for private command history.
Earlier split Actor Chains lack the combined history tables.

The layout marker covers the execution tuples in both Chains, publication and
settlement outboxes, and retained Archives. A pending execution stores three
SQL NULLs; a finalized JSON null stores the text `null` in `result`. An admission
refusal in a settlement outbox is separate from the execution tuple and carries
no `finalizedAt`. A hosted private subscription update has no original consumer release or
original execution outcome on the destination Chain. Each consumer release
retains its own evaluation.

Reject older layouts before an owner opens its first Chain. Native Systems
check SQLite `user_version` on the System catalog, even when it lists no Chains.
Version 3 identifies the outcome columns.

Standalone Aggregate storage requires fixed schema version 25. The
`standaloneCommandOutcomes` table requires `disposition`, `result` and
`finalizedAt` together for every completed execution. Opening version 24 reports `node-storage-reset-required` and preserves the stored
commands. There is no migration. Use empty affected Standalone storage and
obtain separate approval for any reset. Connected Node storage follows
the [browser upgrade policy](/reference/browser#connected-browser-storage-upgrades).

Both `AggregateVersionRepo` and `ServiceVersionRepo` store selection tips,
subscriptions and pending changes. Both `AggregateChain` and `ServiceChain`
retain `selectionAssignments` so a retry can recover the original admitted
command. The assignments retain start and end predecessor IDs, and the
publisher queue retains frozen snapshots and stop progress. The hosted
layout marker includes `private-subscription-v2`.
Check the retained owner declarations even when no Chain has opened yet.
An owner can open its first Chain during the rollout.

The new layout also requires the Actor decision for each authenticated
original and the selected projection key for Actor addresses and subscriber
cursors. If preflight reports `system-worker-storage-layout-incompatible`,
keep the serving release and its data in place. This cutover requires empty
affected backend storage. A reset requires separate approval.
[Connected browser upgrades](/reference/browser#connected-browser-storage-upgrades)
run separately under the Node lease. Incompatible Native layouts require
empty affected storage.

`SystemRepo.preflightDeployment` checks retained declarations, registered
Aggregates, Repo addresses and fixed table names. It reads the SystemRepo
schema and migration ledger and returns the layout with the catalog.
The serving Worker calls `preflightStorage` on each registered owner Repo
through the local namespace
or its pinned release Worker. The call checks the physical columns, indexes,
migration ledger and required source tables without registering or starting
the Repo. A cold Repo repeats these checks under its activation guard before
registration and checks the source again before schema changes.
The separate namespace inventory above covers objects missing from the
catalog.

Each named AgentRepo stores its import attempt, projected rows, checkpoint,
deadlines, producer progress, pending deliveries and failure state. The
[installation walkthrough](/handbook/checkpointed-agent-initialization#when-an-agent-starts)
lists the stable addresses. Replacing a class binding can leave existing
objects unreachable even when the new namespace looks empty.

A missing or different layout marker causes
`system-worker-storage-layout-incompatible`. When verifying the serving
SystemRepo, the CLI reports this as a cause of
`zerospin-deployment-preflight-rejected`. Check the physical namespaces
and retained declarations before changing bindings. Incompatible fixed
storage requires empty affected storage or a separately approved upgrade.
Keep the serving installation intact while deciding how to proceed.

For each registered Agent selected by the serving or proposed SystemSpec,
`SystemRepo.preflightDeployment` calls `preflightStorage` on its
`AggregateAgentRepo` or `ServiceAgentRepo`. This includes a removed Agent
returning under the same name. The check reads the fixed schema, installed
view tables and migration ledger without starting the Agent. The CLI also
checks the serving AgentWorker's local namespace and pinned owner bindings.

Even when every AggregateChain namespace is empty, SystemRepo can still
hold an incompatible accepted declaration. Inspect the catalog separately
before deciding whether any owner storage needs to change.

A successful build, healthcheck, or spec acceptance establishes its own
result. Verify replay and durable publication before moving clients to a new release. [Owner Chain reuse and handoff](/handbook/versioning-and-deployment#reuse-the-owner-chain-across-releases)

## Clean disposable local storage

The pre-release policy requires empty affected fixed storage unless a supported
upgrade path is explicitly approved. For explicitly disposable local backend state,
`zerospin dev --clean` verifies that the current generation and its recorded
predecessors belong to the configured System, publishes a new generation and
retires the previous backend storage. This also works for a recorded older Worker
layout. Unrecorded System storage or inconsistent ancestry blocks replacement.
An empty `--state-dir` starts separate storage. Shopping exposes cleanup through Nx.

```sh
pnpm nx run shopping:zerospin:dev --clean
```

Browser storage belongs to its own origin and has its own upgrade policy.
Use local cleanup only for explicitly authorized disposable state.
For a fresh catalog and command history, see
[Reboot a System](/handbook/versioning-and-deployment#reboot-a-system).

## Diagnose at the failed boundary

A package/typecheck error indicates mismatched source or build dependencies. A config-loading error concerns the current project/config. Authentication failure concerns credentials and verified claims. A promoted-but-uninitialized deployment requires the CLI's actual failure evidence; repeated fresh releases do not repair it. Record the worker/version and command identity before investigating.

For deployment behavior, see [Versioning and deployment](/handbook/versioning-and-deployment) and [Releases and systems](/handbook/releases-and-systems). To inspect the project's authored declarations, see [Studio](/guides/studio).
