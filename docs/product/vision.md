# Lervo product vision

Status: `active`
As of: 2026-12-04

## Purpose

Lervo lets one owner work on repositories with a team of AI agents, and makes that work durable and inspectable without a hosted service. The repository keeps what is reviewed: code, documents, skill definitions, verification definitions and results, environment lookup contracts, and execution events. The Lervo store on the owner's machine keeps what Lervo learns: owner rules, learned skills, agent memory, and the knowledge catalog with its claims and relations. Work continues across sessions and agents without depending on one conversation.

## Product promise

- Lervo runs on the owner's Mac without a hosted service.
- Agents are hired by role, keep their own identity, instructions, and memory, and work in their own worktrees.
- Agents give each other work through work records; a change to a record, not a name in a message, starts an agent.
- Lervo captures the owner's rules from what the owner says and delivers each rule before the reads and actions it covers.
- Codex and Claude share a provider-neutral execution and evidence model.
- Bounded source evidence supplies repository knowledge without requiring a documentation layout.
- Human and agent entrypoints stay short; linked documents hold independent concerns.
- Existing user content changes only after an independent cross-check, as a reversible change reported with its undo command; Lervo never waits for an owner approval.

## Users and organization

Lervo supports developers, researchers, designers, product operators, marketers, and other repository-based roles. Roles differ, but every agent shares one lifecycle for context, capability decisions, evidence, review, and handoff.

Each project has its own team. Hired agents are durable expert identities, not disposable provider sessions: each has a name, a role, a model, the owner's instructions for it alone, and its own memory. Agents mention and give work to each other directly; the product owner sets priorities and decides, and is not a router.

The Lervo ADE is the reference product surface ([ADR-0673](../decisions/execution/applications/0673-make-the-ade-the-reference-surface-and-remove-discord.md)), not the organization runtime or source of truth. Lervo-owned capabilities must be usable and verifiable there. The ADE and the terminal entrypoints use the same headless Lervo core and preserve hired-agent identity, reviewed context, conversation coordinates, work state, authority decisions, evidence, source lifecycle, canonical knowledge, and observability.

## Core concepts

- [Core outcomes](vision/core-outcomes.md): what Lervo must deliver, in order, with felt outcomes and live measures. It sets roadmap priority.
- [Managed execution and evidence](vision/execution.md): adapters, direct terminals, evidence states, and revisioned continuation.
- [Repository knowledge and lifecycle](vision/repository.md): discovery, reviewed migration, document routing, skills, and upgrades.
- [Coordination and governed continuation](vision/coordination.md): headless application contracts, and the Hub design kept until the Hub is rebuilt.
- [Agent organization architecture](../architecture/system/agent-organization.md): project teams, hired experts, and provider-neutral context.
- [Work records](../specifications/knowledge/work-records.md): how agents give, return, and close work.
- [Knowledge store](../specifications/knowledge/knowledge-store.md): owner rules, learned skills, and agent memory in the Lervo store.
- [Product surfaces](../specifications/execution/product-surfaces.md): ADE acceptance, ownership, search, knowledge, observability, and compatibility.

## Non-goals

- Requiring a hosted semantic service or external graph database.
- Automatically treating generated summaries as true or verified.
- Rewriting arbitrary user documents without exact review.
- Treating provider configuration or file presence as proof of use.
- Using fuzzy semantic merge before measured failures justify a separate decision.

## Success criteria

1. A new repository can initialize, migrate knowledge, lint, query, and run locally.
2. An existing repository can migrate without losing user bytes or provider-specific semantics.
3. Codex and Claude pass the same adapter contracts.
4. A clean clone reproduces the repository's reviewed documents, skill definitions, and verification; Lervo knowledge stays in the store on the owner's machine.
5. Generated entrypoints and indexes remain bounded as the repository grows.
6. Every material change has a reviewable plan, verification result, and privacy-bounded event meaning.
7. An initialized repository can converge to an installed Lervo build without hand-composing subsystem migrations or confusing a semantic version with exact runtime bytes.
8. A supported conversation surface can show requested code, perform authorized repository work through the same managed Codex and Claude capabilities as local entrypoints, and return verified results without becoming an execution authority.
9. Installed comparisons demonstrate whether Lervo grounding, evidence, and verification improve exact task outcomes over direct provider baselines. Lervo never substitutes an unsupported universal quality claim for measured results. Measured hits and usage form the operating feedback loop and are reported on every turn.
10. One owner can run a team of agents for each of several projects from one Lervo app. Each hired agent retains isolated durable context and collaborates in conversations, giving and returning work through work records. The team self-organizes: agents give each other work directly, and the product owner staffs missing roles within budget.
11. Every Lervo-owned product capability passes its core contract and a real installed ADE journey on the owner's Mac and in the ADE jobs of Code quality on Linux CI. The ADE reuses the core without a second authority, so a later surface can reuse the same commands.
12. Repository grounding uses the resolved qualified search plan. Knowledge learned through any surface enters the Lervo store only through its one versioning writer, bound to its sources; repository documents change only through review.
13. Product-host, event, and observation evolution remains additive, migration-safe, rollback-aware, and interpretable across current and predecessor releases.

## Related contracts

- [System architecture](../architecture/system.md)
- [Execution and evidence specification](../specifications/execution.md)
- [Repository knowledge compilation](../specs/repository-knowledge-compilation.md)
- [Foundational local-first decision](../decisions/foundation/0001-m0-contracts-and-data-defaults.md)
