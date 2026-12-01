# MOR-542 hosted verification

**Date** 2026-12-01

## Goal

Close the verification record for the Team Chatroom System API cutover once the maintainer reports the hosted customer development deployment and the original client’s read and write results after the second deployment.

## Done

1. Local `main` contains both implementation commits, `82ceb45` and `2732cd3`. The canonical issue records the review, typechecks, builds and Workerd results.
2. Both old Team Chatroom development histories and their file objects were discarded. The current System initialized from empty local storage and the normal seed completed. A dedicated Clerk development user signed in through Team Chatroom and opened the seeded Red attachment. The temporary password was rotated.

## Remaining

1. The maintainer runs the hosted customer development deployment and exercises the original client after the second deployment. The local browser check established attachment access on the clean seed. The hosted check establishes whether an existing client retains both read and write access across redeployment.
2. When those results arrive, record the environment, deployed revisions, original-client read and write observations, and any failure on MOR-542. The issue was **In Progress** at handoff.

## Suggested skills

1. `$implement` for the remaining verification and Linear closeout.
2. `$diagnosing-bugs` if the hosted deployment or original-client check fails.

## Pointers

1. [Canonical issue and verification record](https://linear.app/morganatwork/issue/MOR-542/replace-actor-http-with-system-api-routing-add-server-side-aggregate)
2. [Repository deployment ownership](../../AGENTS.md)
3. [Team Chatroom attachment action](../../examples/team-chatroom/src/zerospin/api.ts)
4. [Separate Cloud API design handoff](MOR-542-handoff-cloud-system-api.md)

## Open decisions

Cloud installation and activation of customer-authored System APIs have their own design discussion. The dev and self-hosted entrypoint checks recorded on MOR-542 provide evidence for those entrypoints only.
