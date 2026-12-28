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

A service uses `defineService({ name })` and `makeService({ definition, version, models, imports, contracts, actors, external })`. Actor contract maps grant ordinary actions. The `actors.system.contracts` map grants claims-free administrative and recorded actions. The `external` map registers external implementations. An [Agent schedule](/reference/sdk#agent-command-schedules) grants an Agent-only contract registered in `contracts`. The release combines explicitly registered contracts with Actor and external declarations in its execution inventory. Listing a contract in `contracts` alone leaves direct invocation private. In the game, the external operation’s declared branch authorizes `applyComputerMove`. A release can also retain a contract purely for replay. List the models the owner actually owns. Do not flatten unrelated owners into one global model registry to make imports convenient.

## Publish an Aggregate selection to a Service

In Team Chatroom, a user needs one inbox for invitations from any Team. Each Team owns its invitations. The Users Service reads the published rows alongside its own verified addresses and response attempts.

Team version 2 registers this Actor under `actors.invitationDirectory`. It selects all invitations. The limited model exposes the target email or user ID, role, expiry, status and responder. The requesting administrator and response action ID stay in Team.

```ts title="src/zerospin/actors/invitationDirectoryV1.ts"
const db = sdk.makeQueryDbVersion({
  models: { teamInvitation: teamInvitationV1 },
});

export const invitationDirectoryV1 = server.makeActor({
  definition: server.defineAggregateActor({ name: 'invitationDirectory' }),
  version: 1,
  db,
  publication: {
    exposedModels: { teamInvitation: publishedInvitationV1 },
  },
  selections: { teamInvitation: db.findMany(teamInvitationV1) },
});
```

Users pins the source and imports the same limited declaration. Each consumer groups every model exposed by the Actor under one namespace. This module uses the shared SDK so the browser can query the imported model.

```ts title="src/zerospin/models/teamInvitations.ts"
export const teamInvitations = sdk.importAggregateSelection({
  aggregate: team,
  aggregateVersion: 2,
  actorName: 'invitationDirectory',
  actorVersion: 1,
  namespace: 'teamInvitations',
  model: publishedInvitationV1,
});
```

[`usersV1`](https://github.com/morgs32/zerospin/blob/main/examples/team-chatroom/src/zerospin/usersV1.ts) registers `imports: { teamInvitation: teamInvitations }` alongside its own `models`. Two Teams can both issue `inv_offer`. Each imported row has its own `id`. The pair `aggregateId` and `resourceId` identifies the original invitation.

Zerospin compares the Actor’s selection before and after the Aggregate’s writes in the same transaction. It sends new or changed rows and removes rows that leave the selection, including changes caused by related models. Creating, revoking or deciding an invitation requires only the Team’s own writes. Other Services can independently import the same directory. Each receives the complete selection first and then [ordered changes across every exposed model](/handbook/system-runtime#deliver-an-actor-selection).

The [account Actor](https://github.com/morgs32/zerospin/blob/main/examples/team-chatroom/src/zerospin/actors/accountV1.ts) selects direct invitations, the user's previous decisions and pending invitations matching a verified email address. An address verified later can reveal an existing invitation without another Team command.

Publication is asynchronous, so an invitation can remain visible briefly after revocation. `Users.respondToInvitation` takes the original Team and invitation IDs and obtains fresh verification for email recipients. `Team.applyInvitationAction` checks the recipient, current status and expiry before granting access. `Users.finishInvitationAction` records the Team’s decision for that attempt, including refusals that leave the invitation unchanged.

See the [SDK reference](/reference/sdk#actor-selection-imports) for declaration rules and [try the invitation flow](/guides/media-library#invite-someone-to-read-team-attachments) in the example.

## Import a Service selection into an Aggregate

Suppose the Users Service owns profiles and each Organization should see only its members. In the Service Actor’s `selections` map, filter profiles by the Organization ID. Zerospin supplies the subscribing Aggregate’s verified ID for `aggregateId`.

```ts
const selections = {
  profile: db.findMany(profile, {
    where: { organizationId: { eq: sql.placeholder('aggregateId') } },
  }),
};
```

Register this Actor as `memberProfiles` and expose `exposedProfile` under `publication.exposedModels.profile`. Use the same limited model in the Organization release’s `imports` map.

```ts
const imports = {
  profile: sdk.importServiceSelection({
    service: users,
    serviceVersion: 1,
    actorName: 'memberProfiles',
    actorVersion: 1,
    namespace: 'members',
    model: exposedProfile,
  }),
};
```

Acme and Beacon use this same declaration. Each instance receives only the profiles selected for its own ID. [Hosted initialization](/handbook/system-runtime#when-the-application-can-use-a-selection) checks the admitted commands’ outcomes for that instance before opening application access.

## Keep commands inside their owner

A contract declares the exact models whose operations it may emit. An actor exposes contracts from that owner and query selections over its allowed models. A session definition selects the browser-visible declarations for that actor. These checks keep a cart command from silently becoming a purchase command in another owner.

Cross-owner work needs an explicit boundary. Shopping's user aggregate freezes checkout lines and schedules an external request for Marketplace's read-only quote. A guarded continuation records authoritative pricing before scheduling payment. Network work runs outside each local transaction. See [external work](/handbook/external-work).

Follow the [command lifecycle](/handbook/command-lifecycle) to see when the owner assigns an ID, commits resources and records an outcome. [Version history](/handbook/version-history) explains how another release evaluates the same input and how a branch inherits its predecessor’s resources.

## Choose the boundary for your app

Put data together when its commands need one coherent owner and atomic state transition. Separate owners when they have different identities, access rules, or lifetimes. For example, a shopper can bring a guest draft into an account through an explicit import command. Changing the live session’s identity would mix two owners’ data.

Do not choose a service merely to avoid supplying an aggregate ID, or create one aggregate per screen. Screens can query several independently owned sessions. The [shared service guide](/guides/shared-services) shows the marketplace choice in executable code.
