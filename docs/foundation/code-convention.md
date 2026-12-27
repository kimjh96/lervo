# Code convention

Status: `active`
As of: 2026-12-09

This convention governs implementation and review. Before editing and completion, assess touched modules against the topic documents below. Automated quality, architecture, type, and test gates support but do not replace structural review.

Each topic document states checkable obligations. Every obligation carries a wrong and a right example taken from a review finding that recurred in this repository, so a reviewer can point at the obligation and the author can see the shape the finding asks for. A topic is added the same way when another review finding recurs.

| Topic                                                                         | What it decides                                                                |
| ----------------------------------------------------------------------------- | ------------------------------------------------------------------------------ |
| [Folder and module structure](code-convention/folder-and-module-structure.md) | Where code lives, when a module splits, and how repository state stays bounded |
| [Separation of concerns](code-convention/separation-of-concerns.md)           | Which layer owns a decision, an effect, a translation, or a representation     |
| [Encapsulation and public surfaces](code-convention/encapsulation.md)         | What a module or package exposes and what callers may reach                    |
| [Design patterns](code-convention/design-patterns.md)                         | When a port, adapter, strategy, or named variant is right, and when not        |
| [No patchwork or hardcoding](code-convention/no-patchwork-or-hardcoding.md)   | Solving the general problem instead of adding one case per observed failure    |

The [Lervo ADE convention](ade-convention.md) extends this convention for the ADE's Rust session host and React interface.

## Gates

Production modules of at least 400 lines require exact-content review in `scripts/code-convention-reviews.json`. A new, changed, or no-longer-large module fails `pnpm code-convention:check` until reviewed again. A module whose statements, as the TypeScript parser reads them, are all re-exports (`export … from "…"`) of a relative path that never climbs above the repository root, so it stays inside whatever the checkout's directory is named, resolved as a URL the way Node resolves it (`%2e%2e` is `..` and `\` is `/`), or of a package by name needs no review: it holds no logic for a review to judge, and the check proves that on every run, so one import, declaration, local export, import attribute, syntax error, or specifier that is a URL, an absolute path, a subpath import, or a path that climbs above the repository root, even one that names its way back in, brings the review back. Its exact-content hash would otherwise be the one line every pair of parallel changes to a package surface conflicts on. The registry is not a debt allowlist: fix confirmed responsibility violations before recording a cohesive module, and never update a content hash without repeating the review.

A named production function longer than 150 lines also fails `pnpm code-convention:check`, unless `scripts/quality/function-length-baseline.json` lists it at no fewer lines. The baseline only shrinks: a listed function may not grow, a shortened one must lower or drop its entry (`node scripts/quality/check-function-length.mjs --write`), and a new long function is split instead of listed. A module under the 400-line review can still hide one function that holds its whole flow; this catches that.

A sentence a person reads in `apps/cli` or a core package comes from `@lervo/message-catalog` by its ID ([ADR-1027](../decisions/foundation/1027-keep-the-core-and-cli-wording-in-one-message-catalog.md)). `node scripts/quality/check-inline-wording.mjs --base <commit>` refuses new prose in that code. Prose only a model or a program reads carries `@reader model <reason>` or `@reader program <reason>` in the JSDoc of its declaration.

## Design priorities

Apply these priorities in order:

1. Preserve domain, evidence, privacy, and failure contracts.
2. Clarify responsibilities and dependency direction.
3. Keep change impact local and behavior independently testable.
4. Reuse a stable concept only when current code proves it is shared.
5. Optimize measured bottlenecks without weakening earlier priorities.

Prefer explicit names and data flow over abbreviations, hidden conventions, or reconstructed control flow. Shorter code is not simpler when it conceals ownership, failures, or side effects. Begin performance work with a reproducible observation. Optimize the measured phase, retain a clear baseline or differential comparison where practical, and preserve determinism and boundary clarity.

## Testability

Tests follow responsibility boundaries rather than compensating for broad modules.

- Test pure decisions without external systems.
- Give every adapter the common contract suite and focused native-boundary cases.
- Test orchestration sequencing, rollback, and failure propagation with explicit port fakes.
- Add regression coverage before or alongside responsibility-preserving extraction.
- Ensure every new test is included by an executed repository test command.

Moved code still requires verification at its new boundary. End-to-end success does not replace focused coverage for independently testable domain decisions or failure mappings.

## Comments and temporary work

Use structure and names to explain behavior. Comments should preserve only inexpressible reasons: security or compatibility constraints, non-obvious ordering, external limits, or a still-relevant rejected alternative.

Do not narrate code, retain change history, or substitute comments for abstractions. A `TODO` or temporary exception must name its removal condition and a traceable owner or issue when one exists.

## Review checklist

Before completing a source change, confirm each item. An item names the topic obligations it checks.

1. Every touched module has one responsibility, a module that gained a second one split in this change or has one bounded follow-up, and a path that callers depend on stays a facade (structure S1 and S2).
2. Every collection the change grows with operations has a stated bound and pruning (structure S3).
3. Entrypoints and views compose, pure evaluation stays free of effects, and provider-specific behavior ends at its adapter (separation C1 to C3).
4. Each invariant has one authoritative implementation, and distinct failure meanings survive every boundary (separation C4 and C5).
5. Callers reach another feature or package only through its narrowest entry, compose its components instead of copying them, every public export is necessary, and no surface widens for tests (encapsulation E1 to E3).
6. Dependencies follow package direction, external systems sit behind ports, every strategy answers variants that exist now, decisions cross boundaries as typed fields, and no abstraction outlives its last caller (patterns P1 to P4).
7. The change fixes the general cause, not the observed instance: no guard matches the text of a command, no check predicts what it can observe, no semantics of an external system is imitated by hand, nothing unrecognized passes silently, and each value is named once (patchwork H1 to H5).
8. Focused tests cover changed decisions and failure mappings, and relevant suites execute them.
9. Every comment and configuration item is currently necessary, and measured performance, privacy, telemetry, documentation, and migration contracts remain true.

## Automated quality and formatting

ESLint owns code-quality defects, and Prettier owns deterministic formatting. `eslint-config-prettier` disables overlapping formatting rules; ESLint does not run Prettier.

- ESLint applies upstream recommended JavaScript and TypeScript rules to repository JavaScript, MJS, CJS, and TypeScript.
- TypeScript remains strict. `pnpm typecheck` is authoritative for type analysis; fast lint does not repeat project-wide typed analysis.
- Prettier uses two-space indentation, semicolons, double quotes, supported trailing commas, a 100-column target, LF endings, and final newlines for code and configuration.
- Browser globals apply only to `apps/hub/assets/**/*.js`; other JavaScript uses Node globals.
- Markdown with an active Lervo normalization record is excluded dynamically because the reviewed document lifecycle owns those exact bytes and external formatting would create a provider-normalization loop. Unregistered, user-owned Markdown remains under Prettier.
- Dependencies, build output, coverage, Lervo durable or rebuildable stores, generated knowledge registries and publications, generated release manifests, the generated SBOM, the pnpm lockfile, and provider instruction bridges are also excluded. Their owning checks verify documents, generated artifacts, and managed instruction blocks.
- The formatter wrapper derives lifecycle-owned paths from tracked normalization records and fails closed on malformed ownership coordinates. The neutral ownership registry, not `.prettierignore`, is authoritative. Knowledge lifecycle operations do not write tracked formatter configuration; repository-local wrappers consume the neutral registry without adding tool-specific canonical rules. A subtree may be compacted only when every included document below it has the same exact owner; broad Markdown globs and unsafe negation remain forbidden.

Never disable a rule repository-wide to bypass a finding. Fix the code when possible. If an exception is necessary, add a narrow inline disable beside its reason. Unused disable directives fail lint.

## Commands

```bash
pnpm lint
pnpm lint:fix
pnpm format:check
pnpm format
pnpm code-convention:check
pnpm quality:check
```

`pnpm check` includes `pnpm quality:check`. Pull requests and pushes to `main` also run the dedicated code-quality workflow. On the host, agents run these through the pre-push check, which scopes ESLint and Prettier to the changed files, and leave whole-repository `pnpm quality:check` to that workflow ([ADR-0718](../decisions/operations/services/continuous-integration/0718-merge-only-up-to-date-pull-requests-and-keep-actions-api-headroom-for-releases.md)). Run broad fixes only when their diff remains within the active task; otherwise format or lint only affected paths.
