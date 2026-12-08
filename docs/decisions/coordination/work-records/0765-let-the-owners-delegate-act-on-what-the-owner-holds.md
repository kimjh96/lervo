# ADR-0765: Let the owner's delegate act on what the owner holds

Status: `accepted`
Decision date: 2026-12-08
Amends: [ADR-0700](0700-call-agents-only-when-work-changes.md) (rule 2, who may act on a record), [work records](../../../specifications/knowledge/work-records.md)
Amended by: [ADR-0771](0771-close-orphaned-work-on-the-approved-commit-main-holds.md) (the delegate also hands on what the owner holds; a result with no commit is taken on the approved commit main holds)
Related: [ADR-0737](0737-judge-work-records-by-what-they-wait-for.md) (case 2, an agent above takes for the owner), [commands](../../../specifications/knowledge/work-records/commands.md)

## Context

On 2026-12-07, 39 open records waited for the owner in this project (pli_c9bad350). Rule 2 had sent each one up past every agent above it. Six had an agent as requester. The other 33 were the owner's own requests: work whose turns stopped at the top, or a question. Several were finished on main: pli_86a2d925 (#1159, #1160), pli_800a1a52 (`9ec2370b8`), and pli_79c9ed94 (#1274).

The owner hired a product owner agent and gave it full authority to decide for them (owner rules `f4d0` and `efd6`). Lervo did not let that agent act on these records:

- `heldResult` in `work-record-moves.ts` lets the requester or an agent above take a result for the owner. `dropWork` and `returnWork` use the same chain, `partiesAbove`.
- A record the owner asked for has no agent above it. `partiesAbove` holds only the owner.
- So for those 33 records, no agent could take, send back, or drop the record. Each waited for the owner, who had handed the decision to the product owner.

## Decision

### 1. The owner's delegate

The owner's delegate is an agent with all four of these properties:

- It is active.
- Its role is `product-owner`.
- Its parent is null, so the owner hired it and no agent stands above it.
- Its origin is not `lervo`.

The records never name the delegate. `lervo work` reads the project's agents and passes `ownerDelegate` to the rules. The core stays free of the agent registry.

### 2. What it may do

While the owner holds a record (`with` is the owner) and did not stop it, the delegate may do what an agent above may do for the owner:

- take its result with `lervo work done <item-id>`;
- send it back, or answer it, with `lervo work return <item-id>`;
- drop it, or set it aside, with `lervo work drop <item-id>`.
- hand it to an active agent with `lervo work assign <item-id> --to <agent-id>` ([ADR-0771](0771-close-orphaned-work-on-the-approved-commit-main-holds.md)).

`delegateHolds` in `work-record-for-owner.ts` decides this. The other rules stay as they are:

- A worker never takes its own result, the delegate included, and a worker never sends its own work back. This holds in every session of the worker, including one in another conversation.
- A record the owner stopped stays the owner's. Only the owner's own words start it again.
- The delegate may drop its own work that the owner holds, as its worker.

### 3. The mark "for the owner"

A change is made for the owner (`changedForOwner`) when all of these hold:

- the record was with the owner before the change;
- an agent made the change;
- that agent was neither the record's worker nor its requester;
- the change did not leave the record open with that agent.

These conditions compare agents, not sessions. A worker may give its result from another conversation (pli_77e9d35f), and that is still a change to its own work.

This covers the delegate and an agent above. The ledger derives the mark from the record before and after each change (`WorkLedger.forOwner`). No event and no schema changes, so stores written before this read the same.

The mark shows in four places:

- The command's answer says "for the owner", for example `Dropped pli_… "…" for the owner.`
- With `--json`, the answer carries `forOwner: true`.
- The line that tells the worker's sessions of the change names the agent ", for the owner,".
- `lervo work list` shows the delegate what the owner holds under "Held by the owner, yours to act on for the owner".

### 4. A registry that does not read

`lervo work` reads the agents only when the owner holds the record. If the registry cannot be read then, the move is refused with `agent_registry_unreadable` and nothing changes. A move the owner has no part in never reads the registry. `list` leaves out what the owner holds, says why in a warning, and still lists the agent's own records. If the owner came to hold the record after the read, the move starts over and reads again.

## Consequences

- The product owner can close the 39 records. Each change says it was made for the owner, so the owner can see later what was decided in their place.
- A project without an active product-owner agent the owner hired behaves as before.
- Out of scope: when rule 2 sends a record to the owner, nobody is called yet. The delegate sees the record in `lervo work list`, not in a turn of its own. [ADR-0768](0768-call-the-owners-delegate-on-what-the-owner-holds.md) now calls the delegate on it.

## Verification

- `packages/repository-knowledge/test/work-record-for-owner.test.ts`: take, send back, and drop by the delegate. The worker cannot take or send back its own result. A stopped record and a record the owner does not hold are refused. Each condition of `changedForOwner` is tested, including a worker, requester, or delegate acting from another conversation. The mark is cleared on the next change.
- `apps/cli/test/work-owner-delegate.test.ts`: `isOwnerDelegate` for each property; `list`, `drop`, `done`, and `return` with the real store and agent registry; and a registry that does not read.
