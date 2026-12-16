<!-- lervo-release package="@lervo/cli" version="0.99.1" schema="1" -->

## What's changed

- Background knowledge no longer retries a review context failure whose cause repeats at the same snapshot, such as a catalog overflow or a broken registry; it settles at once and names the cause. A foreground yield keeps failed attempts, so a repeat reaches attention.
- Background knowledge review, applied-rule reports, and context-quality observations work with more than 64 owner rules, and the owner-rule folder holds as many: bytes bound what is delivered, and only a catalog past 4096 entries is refused.
- Remove the core link's turn.summary command, its result schema, and the reader behind it; the ADE stopped calling it on 2026-12-16 and every record it read stays.
