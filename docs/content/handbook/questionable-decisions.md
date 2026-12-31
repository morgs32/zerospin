---
title: Questionable Decisions
description: Why Zerospin stops retrying an outgoing command after a definitive failure and what would warrant revisiting that choice.
order: 18
---

## Retrying a definitively failed outgoing command

Zerospin offers no framework operation to retry an outgoing command after
the destination Chain definitively refuses admission or an admitted command
finishes with a failure `outcome`.

A lost reply leaves delivery uncertain. The source Chain retries delivery
with the same frozen input and source position so it can
[recover the original result](/handbook/command-lifecycle#follow-a-result-or-a-recorded-command).

After a definitive failure, another attempt is a new decision. For example,
if a shopper has since removed an item, resubmitting the original cart could
order something they no longer want. The application decides whether a new
command still makes sense and which inputs it should use.

Revisit this decision only when developer feedback or a concrete use case
shows why applications need framework support for another attempt.
