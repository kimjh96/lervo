# Knowledge store regression list

Status: `open`
As of: 2026-11-30

Orin posted this list in the main room on 2026-11-30 at 03:43Z, built by reading `main` at `599d94f7d`; Orin did not run the tests. Each item works today and depends on knowledge living in the repository. [ADR-0687](../../decisions/knowledge/store/0687-keep-lervo-knowledge-in-the-lervo-store-not-the-repository.md) is complete for a repository only when every item below is re-checked there with the check it names.

Short paths: `gen/` is `docs/instructions/generated/`, `.k/` is `.lervo/knowledge/`.

## A. Functions that must keep working

### Owner rule delivery

1. Applied owner rules on every prompt read `gen/rule_*.md` twice and compare SHA-256. Tests: `applied-instruction-context`, `terminal-instruction-context`, `terminal-applied-instructions`.
2. SessionStart base block and epoch record. The epoch records only `^docs/instructions/generated/` paths. Tests: `terminal-session-start`, `terminal-session-epoch`.
3. The context server's cached base writes no base when owner rules fail to load. Test: `terminal-cached-base`.
4. The 64-rule folder bound counts folder files; `instruction_catalog_overflow` counts catalog entries past 4096 ([ADR-0819](../../decisions/knowledge/documents/capture/0819-bound-owner-rule-delivery-by-bytes-not-by-a-count-of-64.md)). Tests: `generated-instruction-capacity`, `applied-instruction-context`.
5. The learned notice finds "docs: apply an owner rule" commits under `gen/` with `git log`. Test: `learned-notice`.
6. Managed runs deliver the `AGENTS.md` chain and every generated rule by repository path and byte hash. Tests: `context`, `managed-context-run`, both adapter suites.
7. The `CLAUDE.md` bridge and the `AGENTS.md` route block stay in the repository. Tests: `instruction-bridge`, `cli.test.ts`.
8. Lervo find searches only the working-tree snapshot. Test: `terminal-find-anchors` (unit only).
9. Compact context assembly fails when `.k/policy.yaml` is missing. Tests: `terminal-integration`, `repository-health-prompt`.
10. The knowledge snapshot ID and Stop prefetch are functions of repository bytes and policy. Test: `terminal-knowledge-snapshot`.
11. Stop turn governance compares repository paths. Test: `turn-governance`.

### CLI commands

12. `knowledge query`; a worktree reads the main checkout's evidence root. Tests: `knowledge-query-instructions`, `knowledge-query-unverifiable-evidence`, `cli.test.ts`.
13. `knowledge lint`, including `generated_output_outside_repository`. Tests: `cli.test.ts`, `knowledge-stage-lint`, `publication-root-lint`.
14. `migrate knowledge` and refresh write `.k/` and commit on the base branch. Tests: `repository-layout-migration`, `cross-checked-layout`.
15. `instruction intake`, `retire`, and `status` write `gen/` and commit; cleanup uses `git ls-files`. Tests: `knowledge-durable-instruction`, `instruction-candidate-owner-apply`.
16. `knowledge normalize` writes `.k/document-normalizations/` and rewrites documents. Test: `document-normalization-command`.
17. `knowledge structure` and `revert` undo by commit trailer. Tests: `cross-checked-layout`, `document-structure-*`.
18. `knowledge web` reads `git ls-files` and `.k/source-lineage`. Tests: `knowledge-web`, `relation-web*`.
19. `workstream current` silently falls back to defaults without the policy. Test: `workstream-command`.
20. The knowledge stage of `init` and `upgrade` writes `.k/` and commits 16 plans. Tests: `upgrade-knowledge-*`, `upgrade-command`.

### Convergence, publication, and other repositories

21. One host runs a resident for every registered repository and writes its working tree. Tests: `knowledge-host-residents`, `knowledge-worker-process`.
22. The "Lervo Knowledge" commit. Tests: `knowledge-output-commit*`.
23. Canonicalization worktrees and integration refs. Tests: `canonical-integration-*`, `integration-target-*`.
24. Automatic rule candidate apply and capacity parking; the Hub owner settles a candidate only after its rule commit. Tests: `instruction-candidate-owner-apply`, `repository-knowledge-loop-owner-rules`.
25. Publication: the `lervo/knowledge-outputs` pull request, its merge, and local base catch-up. Tests: `knowledge-publication*`, `knowledge-convergence-owner-publish`.
26. The release hold, repair, and supersession. Tests: `knowledge-publication-release-hold`, `knowledge-supersession`.
27. The cross-host owner lease and fence. Tests: `convergence-owner*`, `knowledge-convergence-owner-http`.
28. Mac and WSL failover, which needs a checkout and `gh` on the taking host. Tests: `convergence-continuity*`, `deployment-knowledge`.
29. Rule candidate and definition exchange through the Hub. Tests: `knowledge-instruction-candidates-http`, `delegation-definition-installation`.
30. The replica coordinator copies repository snapshots between Mac and WSL and prefers the local side for `.k/`. Tests: `repository-replica-*`.
31. Automatic freshness edits to `docs/**`, committed with trailers. Tests: `document-freshness-*`, `freshness-*`.
32. Practice skills written to `.agents/skills/` and `.claude/skills/` and committed. Tests: `practice-*`.
33. A clean clone lints and queries from tracked sidecars alone. Test: `repository-knowledge.test.ts`.

### Repository checks and human documents

34. `docs:check` layout and ADR route checks fail without `.k/document-layout.yaml`. Check: `pnpm docs:check`.
35. `docs:check` relative links: six links point at knowledge files (`docs/decisions/index.md`, ADR-0366, ADR-0652, ADR-0653, ADR-0655, ADR-0675). Check: `pnpm docs:check`.
36. Prettier skips normalized documents through `format-ownership.mjs`. Checks: `pnpm format:check`, `format-ownership.test.mjs`.
37. CI runs `lervo knowledge lint --json` (`code-quality.yml`). Check: that CI step.
38. `AGENTS.md` tells agents to follow every rule under `gen/`. Check: none; review the text.
39. 72 human documents mention knowledge paths (45 ADRs, 21 specifications, and others). Most are prose that goes stale without failing. Check: count by search.

Not affected: `code-convention:check`, `commit:lint`, `release:completion:check`, and `lervo role`. OKF exchange was removed by ADR-0560.

## B. Defects that exist today

1. `check-generated-instructions.mjs` treats a missing folder as zero rules, so after a move it would check nothing and pass.
2. `format-ownership.mjs` treats a missing folder as no records, with the same effect.
3. `repository-quality-snapshot.ts` counted the `AGENTS.md` chain together with the rules against 64, so above 63 rules the main path failed and fell back. This disagreed with the folder bound of 64 from #769; axli had 51 rules. Fixed by ADR-0819: the snapshot, the quality plan, and the folder read the catalog bound of 4096, and `quality-observation-rule-count.test.ts` observes 67 rules.
4. The link from `ade-coordination.md` to a generated rule is not checked, because `docs:check` does not read `docs/specifications` subfolders; it would break silently.
5. No test covers Lervo find end to end or `instructionCapacityParking` directly. `applied-instruction-context.test.ts` covers `instruction_catalog_overflow` past 4096 entries since ADR-0819.

B1 and B2 must fail on a missing folder before any move.

## C. Questions answered by ADR-0687

1. A fresh clone without a Hub: see "A fresh host" in the ADR and [a host without a store](../../specifications/knowledge/knowledge-store.md#a-host-without-a-store).
2. The publication path (items 25 to 28): writers keep publishing a repository until it reaches `store` authority, then the last implementation pull request removes publication.
3. Normalization and freshness edits to repository documents: stored as proposals, offered when an agent's staged change includes the document, and measured by verification check 5.
4. Files a provider finds by repository path: stay; see [the inventory](../../specifications/knowledge/knowledge-store/migration.md#inventory).
5. Whether an agent can read the store: through the CLI and hook delivery only.
6. Undo without Git commits: store versions and the restore command; see [rollback](../../specifications/knowledge/knowledge-store/migration.md#rollback).
7. Old records with repository paths: the alias table; see [repository checks](../../specifications/knowledge/knowledge-store/migration.md#repository-checks).

B1 to B5 each have a disposition in [repository checks](../../specifications/knowledge/knowledge-store/migration.md#repository-checks).
