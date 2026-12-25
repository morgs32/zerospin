---
title: Aggregates and services
description: Choose the data owner and command boundary before designing your application's screens.
order: 2
---

## Start with ownership

An aggregate describes a family of independently identified owners. A game aggregate release describes every game, but `aggregateId` selects one game's authoritative state. A user aggregate can own one user's purchases. Its commands run within that aggregate's boundary.

A service describes shared application state. Shopping's marketplace owns the product catalog; personal carts and purchases belong together in each user's aggregate. A service actor's selections determine which portion of that shared state its session receives.

| Question                        | Aggregate                                   | Service                                        |
| ------------------------------- | ------------------------------------------- | ---------------------------------------------- |
| How do you select the owner?    | Name, version, and an aggregate instance ID | Service name and version                       |
| Typical data                    | One game or one account's private resources | Shared catalog and marketplace resources       |
| What scopes browser visibility? | Aggregate identity plus actor selections    | Actor identity and selections over shared data |
| Browser write helper            | `stageAggregateSessionCommand`              | `stageServiceSessionCommand`                   |
| Success return boundary         | Local prediction and journal attempt        | Local prediction and journal attempt           |

Tic Tac Toe addresses the Aggregate with `<guest UUID>.<game UUID>` and the game row with `gam_<game UUID>`. The `human` Actor checks the guest against the address and selects the corresponding game row.

## Declare the owner explicitly

Call the Zerospin `make*` constructor directly in the file that defines each release. Write its configuration as an inline object literal so readers can see which models, actors, and grants that version selects. Never introduce an application factory such as `makeUserAggregateRelease(version, contracts)` to wrap `makeAggregate`.

Reuse imported declarations as field values. Never pass a prebuilt configuration object, spread it into the literal, or generate it with a helper. The Tic Tac Toe release shows how to name each binding at the call site.

```ts title="src/gameAggregateReleaseV1.ts"
import { defineAggregate } from '@zerospin/sdk';
import { makeAggregate } from '@zerospin/sdk/server';

import { deterministicComputerMove } from './chooseComputerMove';
import { applyComputerMoveV1 } from './contracts/applyComputerMoveV1';
import { playExternalOMoveV1 } from './contracts/playExternalOMoveV1';
import { game } from './gameV1';
import { human } from './humanActorV1';

export const aggregateRelease = makeAggregate({
  definition: defineAggregate({ name: 'game' }),
  version: 1,
  layer: deterministicComputerMove,
  models: { game },
  external: { playExternalOMove: playExternalOMoveV1 },
  contracts: { applyComputerMove: applyComputerMoveV1 },
  actors: { human },
});
```

[The `human` Actor](https://github.com/morgs32/zerospin/blob/main/examples/tic-tac-toe/src/humanActorV1.ts) owns the authoritative guards. Its `playX` guard verifies the game ID and checks the proposed move against the current board. The shared guard checks the move during local prediction and authoritative execution.

A service uses `defineService({ name })` and `makeService({ definition, version, models, contracts, actors, external })`. Actor contract maps grant ordinary actions. The `actors.system.contracts` map grants claims-free administrative and recorded actions. The `external` map registers external implementations. An [Agent schedule](/reference/sdk#agent-command-schedules) grants an Agent-only contract registered in `contracts`. The release combines explicitly registered contracts with Actor and external declarations in its execution inventory. Listing a contract in `contracts` alone leaves direct invocation private. In the game, the external operation’s declared branch authorizes `applyComputerMove`. A release can also retain a contract purely for replay. List the models the owner actually owns. Do not flatten unrelated owners into one global model registry to make imports convenient.

## Keep commands inside their owner

A contract declares the exact models whose operations it may emit. An actor exposes contracts from that owner and query selections over its allowed models. A session definition selects the browser-visible declarations for that actor. These checks keep a cart command from silently becoming a purchase command in another owner.

Cross-owner work needs an explicit boundary. Shopping's user aggregate freezes checkout lines and schedules an external request for Marketplace's read-only quote. A guarded continuation records authoritative pricing before scheduling payment. Network work runs outside each local transaction. See [external work](/handbook/external-work).

Follow the [command lifecycle](/handbook/command-lifecycle) to see when the owner assigns an ID, commits resources and records an outcome. [Version history](/handbook/version-history) explains how another release evaluates the same input and how a branch inherits its predecessor’s resources.

## Choose the boundary for your app

Put data together when its commands need one coherent owner and atomic state transition. Separate owners when they have different identities, access rules, or lifetimes. For example, a shopper can bring a guest draft into an account through an explicit import command. Changing the live session’s identity would mix two owners’ data.

Do not choose a service merely to avoid supplying an aggregate ID, or create one aggregate per screen. Screens can query several independently owned sessions. The [shared service guide](/guides/shared-services) shows the marketplace choice in executable code.
