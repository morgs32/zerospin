# MOR-542 hosted verification

**Date** 2026-12-01

## Goal

Record the maintainer’s hosted customer development deployment and the original client’s read and write results after the second deployment. MOR-542 now uses app-owned HTTP endpoints and release-scoped read APIs.

## Historical System router verification

1. Commits `82ceb45` and `2732cd3` exercised the earlier System router. The canonical issue records the checks from that implementation.
2. Both old Team Chatroom development histories and their file objects were discarded. The current System initialized from empty local storage and the normal seed completed. A dedicated Clerk development user signed in through Team Chatroom and opened the seeded Red attachment. The temporary password was rotated.

## Verified local app endpoints

The current app-owned endpoints passed local verification on 2026-12-01. After an explicit clean of `team-chatroom`, the normal seed completed with both welcome attachments ready. Red opened the welcome text and sent another attachment through its signed-in Actor session. Blue’s multipart upload returned 201. Red’s welcome GET returned 200 with all 31 bytes of `sample.txt` and `text/plain`. The same GET returned 401 anonymously and 404 as Blue. A missing attachment returned 404 for Red. [Development sign-in links](../../examples/team-chatroom/AGENTS.md)

## Remaining

1. The maintainer runs the hosted customer development deployment and exercises the original client after the second deployment. The hosted check establishes whether an existing client retains both read and write access across redeployment.
2. When those results arrive, record the environment, deployed revisions, original-client read and write observations, and any failure on MOR-542. The issue was **In Progress** at handoff.

## Suggested skills

1. `$implement` for the remaining verification and Linear closeout.
2. `$diagnosing-bugs` if the hosted deployment or original-client check fails.

## Pointers

1. [Canonical issue and verification record](https://linear.app/morganatwork/issue/MOR-542/replace-actor-http-with-system-api-routing-add-server-side-aggregate)
2. [Repository deployment ownership](../../AGENTS.md)
3. [Team Chatroom attachment action](../../examples/team-chatroom/src/server/attachments.ts)
4. [Separate Cloud API design handoff](MOR-542-handoff-cloud-system-api.md)

## Open decisions

Customer-managed Instance settings, release grants, hosted R2 secret installation and live cross-account bucket verification are deferred Cloud work. See the [R2 deployment tasks](../../TODOS.md#zerospin-cloud--instance-secrets-for-customer-owned-r2-buckets).
