---
title: Develop and deploy a System
description: Build matching workspace packages, configure local and production workers, and respect immutable declarations and storage cutovers.
order: 11
---

This guide covers **self-hosted on Cloudflare** deployment. You run `zerospin deploy` from your project, and the System runs in your Cloudflare account. With a System **hosted on ZeroSpinner**, ZeroSpinner deploys and runs it in ZeroSpinner’s Cloudflare account.

## Prerequisites

Use Node 24 or newer and the repository's pnpm version. Your backend project needs current workspace CLI/SDK dependencies, Wrangler, and a `zerospin.config.ts`. Production also needs a Cloudflare account with Worker/Durable Object access and Wrangler authentication authorized for the deployment account.

The CLI works from the project directory so it can load that project's config and environment. Prefer the configured Nx commands from the workspace root; they also build dependency libraries. Do not launch a backend from an unrelated working directory and expect it to find your config.

For direct CLI calls, run the project-installed executable from the backend project directory, for example `pnpm exec zerospin dev`. A globally linked CLI can resolve a separate copy of `@zerospin/core` and fail to validate the project's config.

## Choose a Cloudflare account and System name

Authenticate Wrangler on the laptop you will deploy from. Set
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
the authored release Workers and `AgentWorker` in development and deployment.
Supported fields are
`r2_buckets`, `send_email`, `kv_namespaces`, `d1_databases`, `services`,
`vars`. Zerospin reports unsupported fields and conflicts with generated or
telemetry binding names. Configure routes, custom domains, and Worker URL
settings through Cloudflare.
Keep secrets in your local environment or Cloudflare secrets. Restart
`zerospin dev` after editing application Wrangler fields.

## Send a compiled System to the local Cloud prototype

In the Cloud API app’s server environment, set `CLOUD_SYSTEM_SECRET_KEY` to the administrative credential for Cloud’s own System (`sk_dev` in local development). Set `ZEROSPIN_SYSTEM_URL` to that System’s gateway. Start Cloud with `pnpm dev` in the Cloud repository.

Register Shopping’s authored System name and create a personal Instance in the dashboard. Set `ZEROSPIN_SECRET_KEY` in Shopping’s local environment to the secret issued for that Instance. From Shopping, submit the System through the Portless route using the local certificate authority printed at startup.

```sh
NODE_EXTRA_CA_CERTS="$HOME/.portless/ca.pem" ZEROSPIN_API_URL=https://api.zerospin.localhost pnpm exec zerospin cloud deploy
```

The CLI sends the SystemSpec, one compiled module per Aggregate and Service release, and one per selected named Agent. Cloud verifies the bearer secret and the registered System name. The CLI requires a matching SHA-256 digest and a verified installation result.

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

### Check the Agent storage layout

The SystemWorker requires the fixed layout `committed-agent-repos-v2`.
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

## Send a Cloud build to a receipt endpoint

The Cloud API base defaults to `https://api.zerospin.dev`. Override it with `ZEROSPIN_API_URL` for a local API. Set `ZEROSPIN_SECRET_KEY` to your issued Instance secret, then run `zerospin cloud deploy` from the directory containing `zerospin.config.ts`. The CLI sends the encoded SystemSpec and the compiled JavaScript for every declared owner release and selected Agent. The self-hosted and Cloud commands use the same Vite+ compiler. Each Agent module imports its selected Agent release. The declared schedules can include contract code, which runs only on the owner.

The command confirms installation after the endpoint verifies the Instance Worker and returns the matching digest. A digest mismatch reports the SHA-256 digest computed by the CLI.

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
