# Zerospin Examples split benchmark

Keep the current CI grouping. The split saved a median of 26 seconds within pairs, but won three of five pairs. The adoption threshold was a median saving of at least 15 seconds and four wins.

## First attempts

| Pair |                                                                         Control |                                                                           Split | Wall time saved | Runner time change |
| ---- | ------------------------------------------------------------------------------: | ------------------------------------------------------------------------------: | --------------: | -----------------: |
| 1    | [287s](https://github.com/morgs32/zerospin/actions/runs/53147675325/attempts/1) | [247s](https://github.com/morgs32/zerospin/actions/runs/53147699495/attempts/1) |             40s |               +92s |
| 2    | [369s](https://github.com/morgs32/zerospin/actions/runs/53147771799/attempts/1) | [228s](https://github.com/morgs32/zerospin/actions/runs/53147746868/attempts/1) |            141s |               −63s |
| 3    | [481s](https://github.com/morgs32/zerospin/actions/runs/53147817923/attempts/1) | [486s](https://github.com/morgs32/zerospin/actions/runs/53147844811/attempts/1) |             −5s |               −54s |
| 4    | [444s](https://github.com/morgs32/zerospin/actions/runs/53147915556/attempts/1) | [558s](https://github.com/morgs32/zerospin/actions/runs/53147891403/attempts/1) |           −114s |              +196s |
| 5    | [571s](https://github.com/morgs32/zerospin/actions/runs/53147962262/attempts/1) | [545s](https://github.com/morgs32/zerospin/actions/runs/53147986845/attempts/1) |             26s |               −20s |

The median paired runner-time change was −0.97%, within the 2% increase budget. The median Examples job fell from 278s to 205s, while Core and Browser grew from 138s to 215s. Examples finished last in all five controls and three splits. The split Examples job started a median of 257s after dispatch, compared with 185s in the control. The dispersion in job starts limits attribution of wall-time gains to the split.

Every first attempt ran the same 228 Vitest project/file pairs and 3,956 cases, including 77 Workerd project/file pairs. Test names and outcomes matched in order within each module. That check preserves separate occurrences when a module uses the same case title more than once. Local discovery confirmed that the only moves were the two hosted selection suites, which account for 20 cases.

## Reliability and time to green

Both arms passed four of five first attempts. The split's Browser 1/3 run failed on “refuses a delayed view after denial” and reached green in 722s after retry. The control's Browser 3/3 run failed on “retries the offline Team original through the Gateway after a live selection change” and reached green in 669s after retry. All Vitest cases passed in all ten first attempts. The two failures occurred in browser shards outside the changed Vitest groups, and the sample is too small to compare flake rates.

## Method

Both arms ran full CI on benchmark commit `2cff56cd`, based on `9de059e2`. The branch name selected the suite grouping, and both arms emitted the same coverage evidence. Five pairs were dispatched with alternating order, roughly 13 seconds apart within each pair. Runs overlapped, and GitHub runner queueing is included in wall time. Wall time spans workflow creation through completion. Runner time sums the durations of completed, non-skipped jobs. Failed first attempts remain in the wall-time and runner-time comparisons.

[Matched pairs](pairs.csv) · [Workflow attempts](attempts.csv) · [Job timings](jobs.csv) · [Coverage checks](coverage.csv) · [Group discovery](group-discovery.json) · [Case inventories](case-inventories.json.gz)
