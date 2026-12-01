<!-- lervo-release package="@lervo/cli" version="0.77.0" schema="1" -->

## What's changed

- Deliver owner rules where needed (ADR-0687): session start brings only required unscoped rules; a Claude pre-tool hook brings path rules on first read and action rules before commit, push, merge, or claim, once per session; `knowledge rules usage` shows used share.
- Record knowledge delivery (ADR-0692): `lervo upgrade` moves the event writer to schema 20 once every reader, Hub included, reads it. Rollback floor: 0.77.0.
- Record which delivered owner rules reached the model (ADR-0687): after a turn, a detached step matches each loaded rule against the hook context the provider transcript recorded and writes knowledge.delivery.observed.
- Tell the owner when the full owner-rule folder holds a stored rule (#834): intake, attention, and the learned notice say it is held, not in force, with the count and limit; add lervo knowledge instruction withdraw <candidate-id> [--restore].
