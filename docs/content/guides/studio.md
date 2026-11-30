---
title: Inspect declarations and Cloud instances
description: Open the local Declaration Board and inspect active Cloud instance repositories.
order: 12
---

## Open the local Declaration Board

Run the CLI from the project directory containing `zerospin.config.ts`:

```sh
pnpm exec zerospin studio
```

Studio loads `.env.local`, then `.env`, and projects the authored system into
SystemSpec metadata in Node. A React Server Component passes the serialized
metadata to the shared Declaration Board. No running backend or Zerospin secret
key is required.

Pass `--port <number>` to select an integer port from 1 to 65535. The CLI uses
that argument before `PORT`, then defaults to `5555`. It binds to loopback and
fails if the selected port is occupied. Portless supplies the friendly URL used
for browser opening and CLI output. Without Portless, the default URL is
`http://127.0.0.1:5555`. Keep the CLI running while using the
board, and restart it after changing declarations. The CLI owns startup,
cancellation, and server disposal.

The left outline lists Aggregates and Services. Each outline link leads to its
section, with separate Actors, Agents, Models, and Contracts columns. The board
uses the docs app's typography and styling. Model **Fields** and
contract **Payload** disclosures provide compact lists; **View all** opens the
full field table.

## Inspect a Cloud instance

In the Zerospin Cloud customer console, select Organization → System → Instance
→ Studio. Its Declaration Board imports the same `@zerospin/system-diagrams`
package and displays the active deployment's artifact metadata.

Open Repos to browse registered repositories and their table rows. CloudApi
resolves the active deployment and keeps its credentials inside `apis`.
Development instances retain their Clerk-user ownership restriction. Historical
deployment definitions remain available separately; they do not represent a
historical snapshot of current Repo rows.

Opening Studio does not create model rows or start Agent callbacks. Those rows
come from domain command execution and replay. Trace pages and external
trace-provider links are deferred.

## Reuse the Declaration Board

Follow [Render system diagrams](/guides/system-diagrams) to import
`SystemDiagrams` into another React application. Generate
`sdk.makeSystemSpec({ system })` outside the browser and pass the metadata from
the application's server component or existing data-loading path.

Register independent Agent releases in `aggregateAgents` or `serviceAgents`,
scoped by owner and Agent name, with a `releases` registry and an optional `active` version. Omit `active` to stop automation. Each release binds
one exact owner name/version. Studio
displays the registered declarations.
See [Shopping's registration](https://github.com/morgs32/zerospin/blob/main/examples/shopping/src/zerospin/system.ts).

## Inspect an Agent

The Declaration Board shows the Agent’s selected release and its owner. In Cloud Studio’s Repos tab, open the corresponding Agent VersionRepo to inspect its materialized resources and checkpoint. The Agent Node Repo owns execution and pending wakes. [Checkpointed Agent initialization](/handbook/checkpointed-agent-initialization)

## Project Studio commands

Each configured project exposes `pnpm studio` independently of normal
application startup and `dev:app`. Workspace-root commands forward into the
backend directory containing the authored config. Fixed listeners and HTTPS
Portless origins are:

- QRK: `10030`, `studio.qrk.localhost`.
- Stackshirts: `11030`, `studio.stackshirts.localhost`.
- Shopping: `12030`, `studio.shopping.localhost`.
- Tic-tac-toe: `12031`, `studio.tic-tac-toe.localhost`.
- Zerospin Cloud: `13030`, `studio.cloud.localhost`.
- Mentor Mailbox: `14030`, `studio.mentormailbox.localhost`.
- Red Rope Parking: `15030`, `studio.redropeparking.localhost`.
