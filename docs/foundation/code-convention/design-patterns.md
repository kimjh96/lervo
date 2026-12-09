# Design patterns

Status: `active`
As of: 2026-12-09

This part of the [code convention](../code-convention.md) decides when a port, adapter, strategy, or typed contract field is the right shape for a dependency or a variation, and when an abstraction must go. A pattern answers a variation or contract that exists in current code; it is never added for a variation that might come.

- Dependencies flow from applications and adapters toward domain contracts. Core packages never import provider adapters or application entrypoints.
- Pass dependencies explicitly at composition boundaries. Avoid mutable process-wide singletons and helpers that invisibly read time, randomness, environment, filesystem, or network state.
- Model a behavioral variation with named values or a strategy, not with booleans whose combinations nobody documented.
- Prefer additive, backward-compatible changes to a stable contract. Remove or reshape a contract only when its callers, migration, documentation, and verification are in scope.

## P1. Reach an external system through a port that the composition root fills

Models, views, and domain code depend on an interface that names what they need from an external system. The composition root builds the adapter and passes it in, and a lint rule keeps each layer to its dependencies.

- **Wrong:** ADE models and views imported the session-host client, the application commands, and the composition root directly, so a view could not render without a live session host and every test needed one.
- **Right:** `3ca0a3548` adds a ports layer that holds the session host, application commands, notifications, and drafts as interfaces. `main.tsx` builds the adapters, `app/` only binds models and mounts features, and import-boundary lint rules refuse a layer's import past its port.

## P2. Introduce a strategy for variants that exist now, and prove it changes nothing

A strategy replaces branches on a provider, storage, or transport name when two or more implementations exist in current code. The change that introduces it shows that each implementation behaves as the branches did.

- **Wrong:** the knowledge compiler branched on provider names in five places: CLI arguments, the response schema file, output and usage parsing, admission, and native failure detection.
- **Right:** `8c480c4fd` defines a no-capability invocation strategy in `adapter-contract`, which the Claude and Codex adapters implement with their existing logic. A differential run against `origin/main` matched arguments, standard input, schema files, parsed values, usage, errors, availability, and admission for both providers.

## P3. Carry a decision in a typed field of the contract

When one component decides and another acts, the decision crosses the boundary as a required, typed field that the receiver validates. The receiver never recovers it by matching free text such as reason IDs, messages, or labels.

- **Wrong:** owner-rule intake decided that an instruction was "not a rule" by a regular expression over the model's free-form reason IDs (Orin, #1128), so a reworded reason changed the decision.
- **Right:** `7ba272561` adds a required `statesNoRule` boolean to the independent check's response. The parser refuses a response without it, and the fixture provider returns it.

## P4. Remove an abstraction when its last variation or caller goes

An interface, helper module, or gate whose last production caller is gone is deleted in that change. It is not kept for its own tests; a test that still checks a needed behavior moves to that behavior's owner.

- **Wrong:** after the upgrade steps moved, nothing in the CLI called `upgrade-knowledge-gate.ts`, and its two helpers stayed alive only for a stale-lock test.
- **Right:** `c9d5fe2f4` drops the module and points the test at `staleGitIndexLockInstruction` directly, keeping its checks that the removal step quotes a path for the shell and does not change as the lock ages.

## Review questions

1. Does code outside the composition root import an external client, or does it depend on a port?
2. Does a new strategy or interface have at least two current implementations, and did the change show they behave as before?
3. Does any receiver recover a decision from free text instead of a typed field?
4. Did this change leave an abstraction, helper, or gate without a production caller?
