# Lervo Agent Instructions

## Before changing anything

Read only relevant entrypoints and linked ADRs; do not load the entire ADR history by default:

- Product scope or terminology: `README.md`, `docs/product/vision.md`
- Components or data flow: `docs/architecture/system.md`
- Execution, documentation guarantees, telemetry, or skills: `docs/specifications/execution.md`
- Delivery scope or order: `docs/roadmap/v0.md`
- Repository knowledge, migration, claims, relations, or OKF exchange: `docs/specs/repository-knowledge-compilation.md`
- Release impact, version preparation, tags, or publication: `docs/distribution/cli-version-management.md`, `docs/decisions/release/packaging/0221-reviewed-cli-release-preparation.md`

Before committing, follow [the repository commit convention](docs/foundation/commit-convention.md). Optional scopes must exactly match the workspace package name without `@lervo/`; omit scopes for repository-wide changes.

For implementation changes, run `pnpm release:completion:check --base <task-base-revision>` before claiming completion. Add reviewed release intent for CLI or bundled-private behavior. Never push with `--no-verify`. Git runs `node scripts/quality/pre-push-check.mjs` on every push through `.lervo/hooks/pre-push` (ADR-0704); fix what it refuses and push again. Neither `pnpm check`, a current workstream, nor a successful terminal Stop independently proves release readiness.

Before opening or updating a pull request, read [the repository pull-request template](.github/PULL_REQUEST_TEMPLATE.md) and apply the existing [`writing_en-human` policy](packages/core/src/writing-contract.ts) to its title and body. Start the body at H2; GitHub renders the title separately, so never duplicate it with an H1. Preserve every section, replace guidance with exact evidence, and use `N/A: <reason>` where needed. Evaluate each checklist item directly: check it only after observing and recording supporting evidence; record blockers for unchecked items. Never submit prose-only summaries or pre-checked boilerplate.

Merge approved heads with `scripts/quality/landing.mjs land` (ADR-1047).

Follow [the repository code convention](docs/foundation/code-convention.md) as the completion contract. Before editing source, identify its responsibility and dependency boundary. Apply module-split signals and the review checklist to every touched source file; resolve structural violations before completion. Lint and formatting are insufficient.

If a required split materially increases delivery risk, record one bounded follow-up with the exact responsibility and verification. Repeat structural review before refreshing a long-module review hash; the registry records cohesive modules, not unresolved exceptions.

ESLint owns automatable code quality; Prettier owns formatting. The pre-push check above runs both on changed files only. Do not run whole-repository `pnpm quality:check`, `pnpm lint`, or the full suite on the host; CI runs them. Run the tests you touched, [repeat on CI](docs/foundation/code-quality-and-commit-ci.md#repeat-tests), and keep broad automatic-fix diffs within scope.

## Invariants

1. Local execution works without a Hub.
2. Keep provider behavior behind adapters; core execution and evidence contracts must not depend on Codex or Claude.
3. Keep `selected`, `loaded`, `injected`, and `used` distinct; claim only what telemetry proves.
4. Reviewed repository documents, repository state, skill definitions kept in the repository, verification definitions and results, and execution events are canonical in the repository. Lervo knowledge (owner rules, learned skills, the knowledge catalog, normalization and canonicalization results, claims, relations, and citations) is canonical in the Lervo store, where one writer versions it ([ADR-0687](docs/decisions/knowledge/store/0687-keep-lervo-knowledge-in-the-lervo-store-not-the-repository.md)). Graphs, search indexes, and embeddings are rebuildable projections.
5. Separate Lervo-managed and user-owned blocks; never automatically overwrite user-owned content.
6. Mark unobservable direct provider work as `unmanaged`.
7. Keep entrypoints short; move independent concerns into linked files.
8. Generate English documentation through a versioned language boundary by default.
9. Create feature directories only with their first artifact.
10. Keep conversation, memory, learning, recall, and autonomy open by default. At consequential effects (repository writes, deployment, external messages, spend above budget, hiring beyond headcount, and irreversible deletion), cross-check independently, make the effect reversible, and notify after the fact; never wait for an owner approval. Budgets and loop guards are backstops, not admission gates. Credentials are notice-only: report what is missing and continue every stage that does not need them.

## Change contract

- When a design decision changes, update affected documentation and roadmap completion criteria.
- Define each new event or state's name, required fields, privacy handling, and failure meaning.
- Run common contract tests for provider adapters.
- Run relevant tests and document lifecycle checks before finishing implementation.
- For repository-wide knowledge lifecycle changes, run `lervo knowledge lint`; it checks repository policy, layout, and links in store mode. `lervo migrate knowledge` no longer writes repository knowledge files.

## Environment lookup

Before requesting mutable connection or device details, inspect `.lervo/environment-sources/` and `.lervo/environment-targets/`, then refresh observations with `lervo environment query --target <target-id> --json`.

Do not infer current validity from old conversations or observations. Ask only when candidates conflict, validation fails, or authority is missing. Keep secrets out of tracked manifests and `.lervo/state/` out of source documentation.

## Fresh-clone continuation

If a fresh clone has no local or Hub-imported current workstream, recover the next bounded scope from `docs/roadmap/v0.md` and its linked active or planned roadmap. Do not ask the user for a bookkeeping command or assume no prior work. Create the recovered checkpoint before changing repository bytes.

<!-- lervo:begin block=repository_instruction_routes schema=2 -->

## Repository instruction bootstrap

- Read the verified current state with `lervo workstream current --context` before continuing repository work.
- Before changing repository bytes, resolve applicable canonical instructions and portable skills with `lervo knowledge query "<task purpose and target paths>"`; read the returned sources before acting. The knowledge registry is authoritative, so do not grow this entrypoint with one route per rule or skill.
- Before completing a terminal turn, create the first bounded checkpoint with `lervo workstream start` or advance the existing snapshot with `lervo workstream update`; perform this agent bookkeeping without asking the user to run it.
- Translate explicit natural-language requests to hire, assign, inspect, resolve, hand off, or retire repository agents into `lervo agent`, `lervo assignment`, and workstream operations yourself; when authority or scope is ambiguous, record one bounded pending decision instead of guessing or asking for a bookkeeping command.
- Resolve roles with `lervo role list|show|validate`; treat the six built-ins as templates, author a lazy `.lervo/roles/<role-id>.json` source when a requested repository role does not exist, and never bypass version, hash, capability, verification, or ancestry validation.
- Register every subagent with its parent and apply the same durable identity, scoped lease, path-conflict, evidence, verification, and finalization contracts used for root agents.
- Never record owner rules, corrections, or decisions in provider-private memory. Lervo captures them from the conversation and applies owner-stated rules automatically; to record one explicitly, use `lervo knowledge instruction intake`, which writes to the Lervo store. Follow every owner rule Lervo delivers; read the current set with `lervo knowledge rules`.

<!-- lervo:end block=repository_instruction_routes -->
