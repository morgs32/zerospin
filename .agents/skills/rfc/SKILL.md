---
name: rfc
description: >-
  Discuss a Zerospin architecture proposal in chat. Use for an RFC,
  Request for Comments or a proposed design with schemas and workflows.
---

# RFC

1. State the required behavior and sketch the simplest calls from entry to
   completion. Check the Handbook, current code and tests for constraints.
2. Distinguish the proposed design from observed behavior. Use
   `$grill-with-docs` for unsettled decisions. Carry forward agreed choices.
3. Present or revise one proposal in conversation. Show data ownership,
   transaction boundaries, recovery and trade-offs. Include a schema table
   or diagram only where it clarifies the decision. Match numbered annotations
   to the diagram and check links.
4. Ask for feedback on genuinely open choices. Use `$to-spec` when asked to
   capture the agreed plan and verification in Linear. Implementation requires
   a separate request.

## RFC shape

Use only sections that add value, normally in this order:

1. Title and `Draft` status.
2. `Problem and goal`: one compact explanation of what is wrong or missing and
   what outcome the proposal must achieve.
3. `Proposed architecture`: ownership, boundaries, and lifecycle.
4. `Proposed Drizzle schemas`: schema tables and, when useful, an ER diagram.
5. `Workflow`: a sequence diagram, flowchart, or state diagram when necessary.
6. `Annotated workflow steps`: exact ordered annotations for that diagram.
7. `Implementation sketches`: only decision-rich calls, transactions, table
   definitions, and instrumentation; do not write a partial implementation.
8. `Invariants`.
9. `Comments requested`.

## Drizzle schema tables

Prefer one table per proposed Drizzle table:

| Column | Proposed Drizzle shape       | Constraints | Purpose              |
| ------ | ---------------------------- | ----------- | -------------------- |
| `id`   | `primitives.primaryKey(...)` | primary key | Stable row identity. |

For every schema table:

1. Name the owning Durable Object or database.
2. Show every architecture-bearing column, including state discriminants,
   cursors, foreign identifiers, timestamps, and stored payloads.
3. State primary keys, unique constraints, nullability, and important indexes.
4. Distinguish ledger ordering fields from causal or correlation fields.
5. Mark intentionally omitted operational columns instead of implying the
   sketch is an exhaustive generated schema.
6. Do not include compatibility columns or migration paths for superseded
   pre-release state unless the user explicitly approves an exception.

## Diagram rules

1. Use a state diagram for lifecycle transitions, a sequence diagram for
   cross-owner calls, a flowchart for decisions/fixed points, and an ER diagram
   for table relationships.
2. Keep each diagram focused; split persistence, lifecycle, and request flow
   rather than producing one unreadable graph.
3. Use exact owner names such as SystemRepo, ServiceVersionRepo, and
   AggregateChain.
4. For every message, enumerate the exact target fields at first use and state
   which boundary supplies them.
5. Do not mix superseded and proposed architecture in the same diagram.

## Boundaries

1. Do not implement the RFC unless the user separately asks for implementation.
2. Do not present speculative table, method, type, or error names as settled.
3. Do not add alternate designs merely to appear comprehensive; record only
   alternatives the discussion actually needs.

## Done when

1. The proposal is in the conversation or the requested Linear issue.
2. Its problem and goal are concise.
3. Architecturally relevant Drizzle state is represented with schema tables.
4. Ordering-sensitive behavior has a focused diagram with matching annotations.
5. The document shows proposed architecture without presenting it as behavior
   at HEAD.
6. Links and any diagram annotations agree with the proposed calls.
