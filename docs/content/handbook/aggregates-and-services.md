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

A service uses `defineService({ name })` and `makeService({ definition, version, models, subscriptions, contracts, actors, external })`. Actor contract maps grant ordinary actions. The `actors.system.contracts` map grants claims-free administrative and recorded actions. The `external` map registers external implementations. An [Agent schedule](/reference/sdk#agent-command-schedules) grants an Agent-only contract registered in `contracts`. The release combines explicitly registered contracts with Actor and external declarations in its execution inventory. Listing a contract in `contracts` alone leaves direct invocation private. In the game, the external operation’s declared branch authorizes `applyComputerMove`. A release can also retain a contract purely for replay. List the models the owner actually owns. Do not flatten unrelated owners into one global model registry to make imports convenient.

## Subscribe to an Aggregate selection

In Team Chatroom, Red and Blue can each invite the same person using the ID `inv_offer`. Users needs to show both offers in one inbox and send the response to the right Team. Each Team owns its invitations and membership.

Team release 2 registers `invitationPublisherV1` under `actors.invitationPublisher`. The [publisher](/handbook/actors-and-authorization#publish-to-other-releases) opts in to subscriptions from Services in the same System. It selects every invitation, including answered and revoked offers.

```ts title="src/zerospin/actors/invitationPublisherV1.ts"
import * as sdk from '@zerospin/sdk';
import * as server from '@zerospin/sdk/server';

import { teamInvitationV1 } from '../models/teamInvitationV1.ts';

const db = sdk.makeQueryDbVersion({
  models: { teamInvitation: teamInvitationV1 },
});

export const invitationPublisherV1 = server.makeActor({
  definition: server.defineAggregateActor({ name: 'invitationPublisher' }),
  version: 1,
  subscribable: true,
  db,
  exposedModels: { teamInvitation: teamInvitationV1 },
  selections: { teamInvitation: db.findMany(teamInvitationV1) },
});
```

[Users release 1](https://github.com/morgs32/zerospin/blob/main/examples/team-chatroom/src/zerospin/usersV1.ts) pins `subscriptions.teamInvitations` to `{ aggregate: team, version: 2, actor: invitationPublisherV1 }`. Zerospin automatically [enrolls existing and newly registered Teams](/handbook/system-runtime#deliver-an-actor-selection).

The read-only model is `usersV1.subscriptions.teamInvitations.teamInvitation`. The [account Actor](https://github.com/morgs32/zerospin/blob/main/examples/team-chatroom/src/zerospin/actors/accountV1.ts), its response contract and its [browser Session](https://github.com/morgs32/zerospin/blob/main/examples/team-chatroom/src/zerospin/usersSession.ts) need this model before Users is assembled. They use the [shared declaration](/reference/sdk#read-an-aggregate-subscription) `subscribedTeamInvitation` under the key `teamInvitations_teamInvitation`.

### Route a response to the right Team

After Team commits `admin.inviteMember`, Users receives the complete invitation, including `requestedByUserId` and `responseActionId`. The `account@1` Actor selects direct invitations for the signed-in user, invitations they answered and pending invitations matching one of their verified addresses. Verifying an address can reveal an existing offer without another Team command.

The [inbox](https://github.com/morgs32/zerospin/blob/main/examples/team-chatroom/src/InvitationInbox.tsx) reads the account’s selection.

```ts title="src/InvitationInbox.tsx"
const session = useSession(usersSession);
const { data: invitations } = useLiveQuery({
  session,
  query: db =>
    db.findMany(subscribedTeamInvitation, {
      orderBy: { createdAt: 'desc' },
    }),
});
```

Each result pairs `aggregateId` with `resource`. Both invitations keep `resource.id === 'inv_offer'`, their original attributes and their Team timestamps. The inbox keys each row by both IDs. When the recipient accepts an `offer`, the click handler passes both IDs to `users.respondToInvitation@1`.

```ts title="src/InvitationInbox.tsx"
const { aggregateId, resource: invitation } = offer;
stageServiceSessionCommand({
  session,
  contractName: 'respondToInvitation',
  payload: {
    teamId: aggregateId,
    invitationId: invitation.id,
    actionId: makeServiceSessionModelId({
      session,
      model: invitationActionV1,
    }),
    action: 'accept',
  },
});
```

[Users looks up the offer](https://github.com/morgs32/zerospin/blob/main/examples/team-chatroom/src/zerospin/contracts/respondToInvitationV1.ts) with `subscribedTeamInvitation.whereSource({ aggregateId: teamId, id: invitationId })`, checks the recipient and requests fresh verification for an email invitation.

Delivery is asynchronous, so the inbox can still show an offer that Team has revoked. `Team.applyInvitationAction` rechecks the recipient, status and expiry before granting membership. Accepting Red’s offer leaves Blue’s offer pending. `Users.finishInvitationAction` records the result for that attempt, including a refusal.

[Try the invitation flow](/guides/media-library#invite-someone-to-read-team-attachments) in the example or see the [SDK declaration rules](/reference/sdk#actor-subscriptions).

## Subscribe to a Service selection

Suppose Users owns profiles and each Organization should see only its members. The Service Actor filters profiles by the Organization’s ID. Zerospin binds `aggregateId` to the verified ID of the subscribing Aggregate instance.

```ts
export const memberProfilePublisherV1 = server.makeActor({
  definition: server.defineServiceActor({ name: 'memberProfilePublisher' }),
  version: 1,
  subscribable: true,
  db,
  exposedModels: { profile: exposedProfile },
  selections: {
    profile: db.findMany(profile, {
      where: { organizationId: { eq: sql.placeholder('aggregateId') } },
    }),
  },
});
```

Users release 1 registers `memberProfilePublisherV1` under `actors.memberProfilePublisher`. Organization subscribes under `profiles` in `makeAggregate`.

```ts
subscriptions: {
  profiles: {
    service: usersService,
    version: 1,
    actor: memberProfilePublisherV1,
  },
},
```

Acme and Beacon use this same declaration. Each instance receives only the profiles selected for its own ID. [Hosted initialization](/handbook/system-runtime#when-the-application-can-use-a-selection) checks the admitted commands’ outcomes for that instance before opening application access.

## Keep commands inside their owner

A contract declares the exact models whose operations it may emit. An actor exposes contracts from that owner and query selections over its allowed models. A session definition selects the browser-visible declarations for that actor. These checks keep a cart command from silently becoming a purchase command in another owner.

Cross-owner work needs an explicit boundary. Shopping's user aggregate freezes checkout lines and schedules an external request for Marketplace's read-only quote. A guarded continuation records authoritative pricing before scheduling payment. Network work runs outside each local transaction. See [external work](/handbook/external-work).

Follow the [command lifecycle](/handbook/command-lifecycle) to see when the owner assigns an ID, commits resources and records an outcome. [Version history](/handbook/version-history) explains how another release evaluates the same input and how a branch inherits its predecessor’s resources.

## Choose the boundary for your app

Put data together when its commands need one coherent owner and atomic state transition. Separate owners when they have different identities, access rules, or lifetimes. For example, a shopper can bring a guest draft into an account through an explicit import command. Changing the live session’s identity would mix two owners’ data.

Do not choose a service merely to avoid supplying an aggregate ID, or create one aggregate per screen. Screens can query several independently owned sessions. The [shared service guide](/guides/shared-services) shows the marketplace choice in executable code.
