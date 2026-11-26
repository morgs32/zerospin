# Service branch catchup by paging resources

[Canonical spec, MOR-522](https://linear.app/morganatwork/issue/MOR-522/initialize-service-branches-by-paging-predecessor-resources-from)

**Decision, November 26, 2026.** The predecessor's `ServiceVersionRepo` owns
`readPage`. Its existing evaluated-command outbox continues publishing to
`ServiceVersionChain`. Both Service releases bind identical model names and
versions. The [runtime workflow](../architecture/server/CanonicalHistoryHandoff.md#service-resource-branch-initialization)
describes enrollment, page import, history adoption and acknowledgement.

For the original example, a predecessor at 90 can serve the first page if
`ServiceChain` has compacted through at most 90. Enrollment pins the remaining
suffix. An overwrite of a copied resource moves it beyond the cursor. Deletion
does the same and supplies a deletion marker. The child can restart from the
last committed page. If a zero-change command advances the predecessor to 105
on the final page, the child inherits evaluated history through 105 and receives
106 through 110 from `ServiceChain`. Repeating the acknowledgement for 105
preserves later delivery progress.
