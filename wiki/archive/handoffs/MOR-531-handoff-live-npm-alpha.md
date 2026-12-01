# MOR-531 handoff for public npm alpha acceptance

**Completed December 1, 2026.** The release workflow published the retained tarballs for commit `426cf84`. A clean npm install imported `makeSystem` from the SDK and ran `zerospin --help`. Public npm confirmed `alpha` at `1.0.0-alpha.13` for all 19 packages with no staging tags remaining. [Green release workflow](https://github.com/morgs32/zerospin/actions/runs/46725898334) · [Clean-install evidence](https://github.com/morgs32/zerospin/actions/runs/46725898334/job/142932635754)

**2026-11-28** · Finish the GitHub rollout and verify the next maintainer-selected alpha on public npm. [Canonical issue](https://linear.app/morganatwork/issue/MOR-531/publish-the-fixed-zerospin-npm-release-group-after-ci-passes-on-main)

## Historical handoff

Local commit `be6bf2d942e3c836ffd5e67a7698c8cba76425ba` implements the release pipeline. Local acceptance passed for all 19 packages, including interrupted uploads, conflicting tarballs, failed clean installs and retries during partial tag promotion. MOR-531 remains **In Progress**. [Verification evidence](https://linear.app/morganatwork/issue/MOR-531#comment-7586ab87-aa89-4b7e-82d0-4d1f2a603134)

## Remaining

1. Land MOR-531 on hosted `main` and check its CI run. At handoff, GitHub reported `fa83637`. Local history also contains the separate MOR-532 commit `b10e84d` immediately before `be6bf2d`. Fetch and inspect the outgoing commits before pushing, keeping MOR-532 within its own rollout scope. The implementation commit leaves the package group at `1.0.0-alpha.11`, so landing the pipeline alone should run CI without publishing.
2. Configure the GitHub Actions environment `npm-alpha` to allow deployments from `main` and set its `NPM_TOKEN` secret with permission to publish and manage dist-tags for the fixed group. GitHub listed only `nx-cloud-main` and `nx-cloud-pr` at handoff. If the credential requires maintainer input, direct the maintainer to the environment secret form. Verify the environment restriction and secret name without exposing its value. [Release workflow](../../../.github/workflows/publish-alpha.yml)
3. Use the next intended alpha for public acceptance. After the chosen version bump lands on `main`, follow that commit's CI through staging, clean SDK and CLI startup, and promotion. If interrupted, rerun the failed jobs in the original CI run to reuse its tarballs. [Release procedure](../../../README.md#public-npm-prereleases)
4. Record the release commit, passing CI run URL, exact public versions, SDK import and CLI startup results, and final `alpha` tag readback for every fixed-group member on MOR-531. Close the issue and archive this handoff after those checks pass.

## Suggested skills

1. `$implement` for the outstanding rollout, verification and Linear closure.
2. `$monitor-ci` when following the hosted CI run. The npm staging and promotion jobs are in GitHub Actions.

## Open decisions

The maintainer selects the exact next public version and its timing. Versions `1.0.0-alpha.12` through `1.0.0-alpha.14` in the local evidence were disposable Verdaccio candidates.
