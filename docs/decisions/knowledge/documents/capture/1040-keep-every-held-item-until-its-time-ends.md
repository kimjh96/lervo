# ADR-1040: Keep every held item until its time ends

Status: `accepted`
Decision date: 2026-12-27
Amends: [ADR-0467](../0467-capture-owner-turns-semantically-in-the-knowledge-resident.md) (held items: no count limit instead of 16, and a removal date shown for seven days)
Related: [ADR-0710](0710-close-held-captures-a-stored-rule-covers-or-that-only-settle-one-piece-of-work.md) (a review closes held items), [ADR-1006](1006-keep-an-owner-message-waiting-as-long-as-its-words-are-kept.md) (an owner message never leaves the queue unseen)

## Context

What the owner said and Lervo could not store as a rule is held and shown as Lervo debt. A held decision, and a rule the cross-check rejected twice, live in `state.json`. Every write kept only the newest 16 of them. A seventeenth removed the oldest, and no count, event, or attention item said so. The 30-day limit removed an item from the state without notice too, while a held-rule file was listed as leaving for seven days first.

On 2026-12-27 the installed repositories held at most 4 such items each, so nobody is known to have lost one to the count. Whether it happened earlier is unknown, because nothing recorded it.

## Decision

1. **Time removes a held item, and the arrival of another never does.** The state keeps every held item for 30 days from its capture or its reopening.
2. **A removal is announced for seven days.** One function (`heldAt`) decides this for the state and for held-rule files. The first write in an item's last seven days gives it `removeAfter`, and it stays until that date passes. A host that ran nothing for a month marks an item first and removes it a week later. Attention names the date for every kind of held item.
3. **A state its reader would refuse is not written.** The reader and the writer share one bound, 16 MiB, as other records that grow per item do. A larger write fails with `private_record_too_large`, and the file before it stays.

## Options left out

- **Count what falls out, and keep 16.** The owner would learn of the loss, and the words would still be gone.
- **Wait in the queue for room, as held rules do at 64.** A decision would wait behind 16 others that need nothing from it, and each attempt would call the provider again.

## Consequences

- A review still reads at most eight items per call and one call per cycle, so more held items make the wait longer, not a cycle more expensive.
- The state is written whole, so its size follows the items held now. The 30 days and the review bound them.
- A release up to 0.106.7 cuts the state to 16 items again on its next write, and sets aside a state over 256 KiB.

## Verification

- A cycle that holds a seventeenth item keeps the sixteen before it.
- Two hundred items are read back as they were written, and a state over the bound is refused with the earlier file unchanged.
- After two months without a run, an item is marked, stays for seven days, and then goes.
- An item closed by a review and reopened carries no earlier removal date.
