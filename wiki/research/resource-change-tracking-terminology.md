# Resource change tracking

SQL Server calls the pattern **change tracking**. Its CHANGETABLE function returns one entry per changed key even after repeated edits. Readers can join the key to the source table for current values. [Microsoft CHANGETABLE documentation](https://learn.microsoft.com/en-us/sql/relational-databases/system-functions/changetable-transact-sql)

Zerospin’s reader orders entries by lastIndex, modelName and resourceId, loads current model rows for live entries, emits deletion markers and supplies an inclusive checkpoint on the final page. [Page reader](../../packages/system-worker/src/resourceBranch/readResourceBranchPage.ts)

Candidate names are `resourceChangeIndex` for the table and `readResourceChangePage` for the shared reader. Branch initialization and actor initialization describe callers.
