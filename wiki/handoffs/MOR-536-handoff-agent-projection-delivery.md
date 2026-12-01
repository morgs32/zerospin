# Handoff for the Shopping staging rollout

November 30, 2026 · Shopping staging Instance `abc123` · [MOR-536](https://linear.app/morganatwork/issue/MOR-536/compile-active-backend-agentworkers-with-vite-and-initialize-their)

## Goal

Resume the first self-hosted deployment with `user/purchases@1`, then promote the same installation to `user/purchases@2`. Verify that the original client can read and write after promotion.

## Done

1. Local `main` commit `1df8dfc` implements the private InstanceRouter, checkpointed Agent initialization, retirement and admission. Local Shopping retained its `user@1` pin and purchases Node across the promotion. Both local storage archives are preserved. The Cloud receipt, runtime checks and review are recorded on the issue. [Verification record](https://linear.app/morganatwork/issue/MOR-536/compile-active-backend-agentworkers-with-vite-and-initialize-their#comment-ddce7904-bd39-4ade-a860-79f4ce8107ff)
2. Morgan authorized replacing and redeploying the nine staging scripts. The reset removed those scripts and their 42 Durable Object namespaces. Stage A created bootstrap version `c8c460b5-4e69-4940-bf00-18d5ad13b674` and SystemRepo namespace `5a366aac8e7e44fea4201df2644dfd75`. Cloudflare then refused the first catalog read because the account had exhausted its daily Durable Objects request quota. At handoff, staging had no accepted SystemSpec. The CLI successfully reopened its saved bootstrap record.

3. Morgan directly reconfirmed both deployments. The saved bootstrap record matched its recorded SHA-256. At 8:20 and 9:30 a.m. Chicago time on November 30, Stage A reached the same serving bootstrap deployment `618f3fc8-682d-4cac-840e-d7d3692402d5`. Both attempts stopped before SystemSpec acceptance with `zerospin-deployment-system-repo-unavailable` during retained catalog preflight. Neither response included the underlying provider cause. The 8:20 result is on MOR-536. Stage B has not started.

## Remaining

1. Work in the existing Zerospin checkout. The Stage A project, bootstrap record and rollout inventory are Git-ignored and live together there. Check the serving bootstrap identity and Durable Object availability. If the same daily limit still applies, resume at the next reset, November 30 at 6 p.m. Chicago time (December 1 at 00:00 UTC). [Recovery commands](../../examples/shopping/.wrangler/zerospin/MOR-536-staging-recovery/RESUME.md) · [Cloudflare daily limits](https://developers.cloudflare.com/durable-objects/platform/pricing/)
2. Run Stage A from the saved recovery project. Confirm SystemRepo accepted its SystemSpec and the selected purchases@1 installation serves. Record the stable SystemRepo namespace ID, named purchases script and namespace IDs, retained `user@1` release pin, and reservations@1 serving version. Preserve an original Stage A client and known data for Morgan’s continuity check.
3. Run Stage B from the checked-in Shopping project against that same staging storage. Verify purchases@2 serves at the same script and namespace IDs, `user@1` retains its pin, and reservations@1 still works. Both deployment commands are already authorized. Reuse the fresh namespace throughout recovery and promotion.
4. Ask Morgan to read the known data and perform a write from the original client. Record the observed result with the deployment and namespace evidence on MOR-536. Close the issue and archive this handoff after those checks pass.

## Suggested skills

1. `$implement` for deployment recovery, verification and Linear closure.
2. `$grill-me` for the requested interview. Ask one question at a time, starting with how Morgan will identify and preserve the original Stage A client and its known data before promotion. The receiving chat owns the 6 p.m. retry.

## Pointers

1. [Stage A and B commands](../../examples/shopping/.wrangler/zerospin/MOR-536-staging-recovery/RESUME.md) · [Staging rollout inventory](../../examples/shopping/.wrangler/zerospin/MOR-536-staging-recovery/rollout.json)
2. [Self-hosted deployment](../architecture/SelfHostedDeployment.md) · [Checkpointed Agent initialization](../../docs/content/handbook/checkpointed-agent-initialization.md)

## Open decisions

Morgan owns the original-client verification. Any change to account billing, deployment destination or storage-reset scope requires a separate decision.
