---
title: Zerospin in your application
description: Describe how people work in your domain, what their actions change, and how the system responds.
order: 1
---

## A Zerospin System must describe its domain

**Someone who knows the work should recognize the models, explain who performs each action, and predict what the system does next.** Use the words those people use. Models describe the things and relationships they care about. Commands express the actions that change those models. Agents describe how the system reacts when model state calls for further action.

Consider a team chatroom. A member says, “I sent a message with a photo.” In that workflow, `sendMessage` takes the attachments and records them with the message. If members can add files to a message after sending it, that is a distinct action, `attachFileToMessage`. A **Message** and its **Attachments** tell a teammate what happened and where to find the photo. A command such as `setFileReference(assetId, true)` loses both the member’s intent and the identity of the message. The contract that performs the member’s action should record the relationship itself.

Give an Agent an equally concrete job. In Shopping, the `reservations` Agent selects promotion reservations awaiting a purchase. At a reservation’s expiry it stages `releaseUncommittedReservation`. That command checks whether the reservation is still uncommitted and due, then releases it. [Shopping’s reservations Agent](https://github.com/morgs32/zerospin/blob/main/examples/shopping/src/zerospin/agents/reservationsAgentV1.ts)

## What you build

Zerospin lets you describe your application's data, the commands that change it, and the data each authenticated actor may see. Your React UI reads a local SQLite projection. An aggregate command can update that projection immediately, while a durable browser worker and the server carry the command through admission and execution.

The important pieces are ordinary TypeScript declarations:

| Piece                | Your decision                                            | Example                                                             |
| -------------------- | -------------------------------------------------------- | ------------------------------------------------------------------- |
| Model                | What a resource contains                                 | A game board, cart item, or purchase                                |
| Contract             | What a command accepts, checks, changes, and returns     | Play a square or add an item to a cart                              |
| Aggregate or service | Who owns those resources and commands                    | One game aggregate or the shared marketplace service                |
| Actor                | Which authenticated identity may read and act            | Human player, shopper, or catalog reader                            |
| Agent                | When the system should act and which command it stages   | Release an uncommitted promotion reservation at expiry              |
| Release              | The exact versions wired together and their dependencies | `game@1` with models, contracts, a human Actor and a provider Layer |
| Session definition   | What a browser needs for one capability                  | The human player's game session                                     |
| Session instance     | The live connection for one resource and identity        | This tab's game and player                                          |
| System config        | Where this authored system runs                          | A stable system ID                                                  |

You still build the application: routing, screens, authentication UI, notifications, and domain behavior. Zerospin supplies the command and projection machinery around those decisions.

## Read a runnable example first

Start with the [workspace quickstart](/guides/quickstart), then [build the first feature](/guides/build-first-feature). The [Tic Tac Toe source](https://github.com/morgs32/zerospin/tree/main/examples/tic-tac-toe) shows the whole path without a commerce domain: X stages a move locally; authoritative validation accepts it; an external server command chooses and applies O's response, even after the tab closes.

Use [Shopping](https://github.com/morgs32/zerospin/tree/main/examples/shopping) when you need authenticated users, shared services, cart ownership, checkout, payment, or fulfillment. Its contracts show where business rules must run against authoritative data and how a user aggregate requests authoritative catalog pricing before payment.

These docs describe **current unreleased workspace source**. Package manifests may have a published version number; that does not mean the registry package with that number contains the APIs shown here. Use the workspace setup in the quickstart and keep declarations, browser packages, and backend code from the same source revision.

## Applications this handbook is written for

The intended reader is a developer adding Zerospin to their own app. Three existing applications make the domain decisions concrete:

- **Red Rope Parking** has members, cars, and member-owned fleets. A command must verify fleet ownership before editing or moving a car.
- **QRK** has sites, pages, and library content. Its data gives a useful example of related resources, ordered content, and user-owned publishing state.
- **Stackshirts** has guest designs that can move into an authenticated account. A local guest session and an account session have different identities and lifetimes; importing a design is an explicit domain operation.

Those applications currently contain integrations authored against older Zerospin APIs. They establish the audience and domain examples; the snippets in this handbook follow the current upstream SDK and runnable Zerospin examples. Follow [adding Zerospin to an existing app](/guides/add-to-existing-app) when applying these ideas to a consumer application.

## Follow a command through the system

A game shows a player's move as soon as the tab commits its local transaction.
That move can still fail when the game checks whose turn it is. To understand
what the player sees, follow the same move across these boundaries.

1. [Sessions and synchronization](/handbook/sessions-and-synchronization)
   explains staging, the journal and Node retention. [Session hosts](/handbook/session-hosts)
   covers a reload, competing tabs and offline recovery.
2. [Command lifecycle](/handbook/command-lifecycle) follows the move from
   admission through original execution, retention of the outcome and
   delivery to other owners. [External work](/handbook/external-work)
   explains how a computer opponent can respond even after the tab closes.
3. [Version history](/handbook/version-history) shows how each release publishes
   its evaluation. [Selected views](/handbook/selected-views) follows the
   result back to the player and into backend Agent projections.
4. [Reads and transactions](/handbook/reads-and-transactions) explains
   why the player's board and an administrative query can disagree briefly,
   and which changes trigger a new read.

For the lifecycle of the underlying deployment, start with
[how a System starts and recovers](/handbook/system-runtime).

## Learn only the Effect you need

An `Effect` is a description of work that can return a value, fail, and require dependencies. `Effect.gen(function* () { ... })` lets you sequence that work; `yield*` runs a step inside the enclosing Effect. A `Layer` supplies dependencies for a runtime lifetime. Contract programs receive named recording methods and return Effects containing only their domain result. Yielding a recording method validates and collects a deferred description; the checked evaluator returns the complete validated `{ operations, result }` batch, and the owning workflow applies it in its transaction.

The handbook introduces each construct where it changes what your application does. You do not need to design a runtime: the browser session owns one privately, and the backend config supplies one for the system. Continue with [aggregates and services](/handbook/aggregates-and-services).
