<!-- lervo-release package="@lervo/cli" version="0.78.0" schema="1" -->

## What's changed

- lervo terminal declare binds only the turn's own changes, so switching branches or merging older work during a turn no longer refuses the declaration.
- Rooms: only the agent a sub-conversation reported to answers it below, and only for a reporter with no session in the parent; other answers stay where they were asked.
- Rule lifecycle: an owner's rewrite of a rule decides its state, scope, and stated weight again, so a dormant, superseded, or retired rule the owner rewrites is delivered.
- Rule lifecycle: observed rule violations are recorded in the host knowledge store, where a required-weight raise checks its evidence.
- Store each owner rule's lifecycle (ADR-0687): state, weight, and scope live in a rule_profile item, changed only on evidence as a new version with its event; add lervo knowledge rules restore <rule-id>.
- The ADE turn card counts the owner rules delivered and reached during the turn from the knowledge store, and no longer shows rules not yet due as cut.
