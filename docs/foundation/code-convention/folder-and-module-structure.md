# Folder and module structure

Status: `active`
As of: 2026-12-09

This part of the [code convention](../code-convention.md) decides where code lives, when a module splits, and how state that operations write stays bounded. File length is a review signal, not a target: the 400-line review and the 150-line function baseline in the [gates](../code-convention.md#gates) only make a reviewer look.

- Name a module for its responsibility. Do not collect unrelated behavior in a generic `manager`, `service`, `helper`, or `utils` module; a name that needs unrelated nouns marks a boundary that is too broad.
- Keep implementations, private types, constants, and focused tests beside their owner. Promote code to a shared module or package only when current callers share its semantics and lifecycle; similar syntax is not enough, and local duplication is better than a premature shared module.
- Create a directory with its first real artifact, never as a speculative hierarchy.
- Declarative schemas, fixtures, protocol catalogs, and generated sources may be long; the logic that consumes them stays separate.

A module needs review for splitting when one of these holds:

- parsing or transport handling mixes with domain decisions;
- pure evaluation or rendering mixes with filesystem, network, database, process, or event mutation;
- one module integrates more than one external system;
- unrelated policy changes keep touching the same file;
- its tests need distinct fixture families or extensive mocks for independent behavior;
- an entrypoint is no longer a short composition of named operations.

## S1. Split by responsibility, in the change that adds the second one

When a module holds two responsibilities, the change that touches them separates them, moving whole responsibilities and not line ranges. If moving them would materially raise delivery risk, record one bounded follow-up that names the exact responsibility and its verification, never a generic refactoring note.

- **Wrong:** after a merge with main, `work-room-deliveries.ts` reached 408 lines because it both delivered work-room messages and read the records of every served repository: results landed, recorded senders, the session that worked last, and the next record time.
- **Right:** `dd377cdc0` moves the record readers to `work-room-records.ts`, a responsibility with its own reason to change, so the delivery module is reviewed for delivery alone.

## S2. Keep a stable path as a short facade when its implementation splits

When callers, scripts, or documentation depend on a module's path, the split keeps that path and moves the implementation behind it. The facade re-exports or dispatches; it holds no logic of its own.

- **Wrong:** the repository knowledge CLI held OKF exchange, semantic review, semantic materialization, document structure, the instruction bridge, migration, formatting, and dispatch in one command module.
- **Right:** the [convention audit](../../evidence/quality/repository-code-convention-audit.md) split it by those responsibilities and kept `knowledge-command.ts` as a short facade and dispatcher. `4eaa2ef52` did the same for a package index that reached the review line: the change-time freshness surface comes from one re-export module.

## S3. Bound every collection that grows with operations before it lands

State that gains an entry per event, run, release, activation, or agent has a stated bound and a pruning rule in the change that introduces it. Do not append to one file without end, and do not replace that with one file per event in a single directory. Durable history belongs in a canonical system that already retains it, such as Git, the event store, or an explicitly retained release record. Tests and fixtures may hold collections bounded by their own lifecycle.

- **Wrong:** every event writer activation kept a full `VACUUM INTO` copy of the event store and nothing removed the older ones, so one checkout held about 780 MB of them; every Lervo worker renewal retired the previous workers, whose records stayed in the agent registry.
- **Right:** `7c8f1fd37` adds a retention stage that keeps the rollback point and removes a superseded backup 14 days after the next activation, keeping everything when the state cannot be read ([ADR-0651](../../decisions/operations/storage/0651-prune-superseded-event-writer-backups.md)); `ccb80d211` prunes retired Lervo agents to the latest 32, keeping any that an assignment, a live workspace, or a parent link still names ([ADR-0643](../../decisions/execution/orchestration/0643-record-which-agents-are-lervos-own.md)).

## Review questions

1. Does each touched module have one responsibility and one main reason to change?
2. Did a module that gained a second responsibility split in this change, or does one bounded follow-up name what moves and how it is verified?
3. Does a path that callers depend on stay a facade with no logic?
4. Does every collection this change grows have a bound and a pruning rule?
