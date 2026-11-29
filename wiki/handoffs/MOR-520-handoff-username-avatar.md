# MOR-520 username avatar verification

**Date** 2026-11-25  
**Focus** Finish local verification of the connected avatar story.

## Goal

Complete the remaining acceptance checks and record the results on [MOR-520](https://linear.app/morganatwork/issue/MOR-520). The issue was left In Progress.

## Done

Local main commit `7518ce4` implements the example. TypeScript and Storybook build checks passed. Chrome displayed the connected profile and current avatar. The [verification comment](https://linear.app/morganatwork/issue/MOR-520#comment-b7043f0a-14bc-4347-8aaa-b891550787a7) records the successful upload, matching retry, conflicting upload, invalid image and byte-for-byte read checks.

## Remaining

1. Recheck the checkout and running services. On the last restart, Storybook started, but `zerospin dev` exited during SystemSpec registration. The executing Worker version for `user@1` differed from the version recorded by SystemRepo. The resulting gateway 502 prevented the R2 failure check from reaching the upload handler.
2. Once the SystemSpec is accepted, open the connected story at the existing username Portless origin. Save a username, upload a photo through the chooser, reload, then replace it. Confirm the saved name and the replacement photo. The previous chooser interaction was interrupted before its result could be observed.
3. Open the standalone username story. Save a name, then submit a blank name and verify the greeting clears.
4. With an avatar already selected, simulate an R2 write failure after reservation. Verify the previous photo still reads byte-for-byte, then retry with the same asset ID and verify the replacement reads back. Record the results on MOR-520 and close it when all checks pass.

## Suggested skills

1. `$implement` — resume the outstanding acceptance checks and update Linear.
2. `$diagnosing-bugs` — investigate retained Worker version registration if that becomes the agreed scope.

## Pointers

1. [Example startup and story links](../../examples/username/README.md)
2. [Upload and read handler](../../examples/username/src/avatarApi.ts)
3. [Retained version check](../../packages/system-worker/src/SystemRepo/registerSystemSpec/registerSystemSpecTx.ts)

## Open decisions

Morgan was asked whether verification may use a separate local `--state-dir` behind the same Storybook URL. That question was unanswered at handoff. Preserve the existing storage. A fresh-directory run can verify the avatar behavior; the retained-state restart failure would remain a separate finding.
