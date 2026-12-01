# Type-checking Aggregate session definitions

**2026-11-30** · Design interview before the canonical Linear spec.

## Goal

Catch a mismatch where the developer writes the session definition. Given the System type, resolve the named Aggregate release, then its bound Actor release. Check the session’s selected models, contracts and GET templates against what that Actor exposes. Use the session’s own GET selection to type the URL call.

## Agreed authoring shape

Morgan chose the curried constructor. The System is a type-only dependency. The second call infers the session’s literal selections. The example’s System declaration and session definition should both use `team-chatroom`.

```ts
import type { system } from './system';

const teamMemberSessionDefinition = makeAggregateSessionDefinition<
  typeof system
>()({
  systemName: 'team-chatroom',
  sessionName: 'teamMemberSession',
  aggregateName: 'team',
  aggregateVersion: 1,
  actorName: 'teamMember',
  actorVersion: 1,
  models: {},
  contracts: {},
  http: { GET: ['/files/:assetId'] },
});
```

The intended lookup is `system.aggregates.team.releases[1].actors.teamMember`. The Actor version must match that binding. The intended caller example is `session.url('/files/:assetId', { assetId })`.

## Current evidence

Use [PR #5](https://github.com/morgs32/zerospin/pull/5) head `07fbffc` as the assumed baseline from [MOR-540](https://linear.app/morganatwork/issue/MOR-540). The session typing work is a follow-up. Check current source before drafting the spec.

1. [makeAggregateSessionDefinition](../../packages/core/src/sessionDefinition/makeAggregateSessionDefinition.ts) checks the session’s own models and contracts. [validateAggregateSessionLock](../../packages/system-worker/src/AggregateVersionRepo/authorizeAggregateSession/validateAggregateSessionLock.ts) checks selections against the bound Actor at runtime.
2. [teamMemberV1](../../examples/team-chatroom/src/zerospin/teamMemberV1.ts) implements the private GET and has no connected sessions. [system.ts](../../examples/team-chatroom/src/zerospin/system.ts) used `team-chatroom-files` at the PR head.
3. [ICapturedActorHttp](../../packages/core/src/actorHttp/actorHttp.ts) exposes a matcher. The authored GET path literals need to survive in the Actor release type for the constructor to check them.

## Interview and remaining work

1. Start with the Team Chatroom call site. Given that this Actor only serves HTTP, what should supply the Aggregate instance address and expose the typed URL builder? Trace existing URL construction before asking Morgan to choose.
2. Check which literal identities and route templates survive the existing release constructors, including inherited HTTP declarations. Resolve any remaining questions about the compatibility checks and the scope of the constructor change with one concrete example at a time.
3. Once the material choices are settled, write the canonical follow-up issue in Linear team MOR, including a minimal positive and negative type-check example.

## Suggested skills

1. `$grill-me` with `$grill-with-docs` for the design interview. Ask one question and wait for Morgan’s answer.
2. `$to-spec` after the interview for the canonical Linear issue.
