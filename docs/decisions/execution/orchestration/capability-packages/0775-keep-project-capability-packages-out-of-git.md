# ADR-0775: Keep project capability packages out of Git

Status: `accepted`
Decision date: 2026-12-08
Amends: [ADR-0210](../0210-local-first-capability-package-supply-chain.md) ("Package boundary"), [Storage and installation](../../../../specifications/execution/capabilities/local-package-contract/storage-and-installation.md)
Supersedes the work item `pli_9052defa`, which this decision absorbs.

## Context

On 2026-12-08, the owner's `~/Lervo/lervo` checkout held 42 untracked files under `.lervo/capabilities/packages/`: versions 1.0.0 through 1.0.6 of `deploy-lervo-release`, written between 2026-11-28 and 2026-12-05. Sena removed them by hand before fast-forwarding `main`.

`lervo upgrade`, `lervo init`, and `lervo project add` package each loose skill under `.agents/skills/` into `.lervo/capabilities/packages/<id>@<version>/`. A loose skill has no authored manifest, so Lervo versions it: when its bytes change, the migration installs the next patch version and keeps the earlier ones, because a coordinate is immutable. The repository neither tracked nor ignored that folder. Each skill edit therefore left one more untracked package directory. Another project, flemo, committed the same folder instead, so its history grew by one package copy per skill edit.

The code already treated the folder as local state. `apps/cli/src/project-add.ts` says a clone of a Lervo project starts without it. ADR-0210 calls `.lervo/capabilities.lock` rebuildable, and the skill source under `.agents/skills/` is canonical in the repository (AGENTS.md invariant 4).

## Decision

1. **Project capability packages are host-local state.** Git never needs them: a loose skill's package is rebuilt from `.agents/skills/` by the next migration, and an installed package is installed again from its source. A skill that a team shares is shared through `.agents/skills/`.
2. **The folder ignores itself.** Before it writes a project package, `installCapabilityPackage` creates `.lervo/capabilities/.gitignore` with `*`. The pattern also covers the ignore file, so marking the folder adds no untracked bytes and no tracked change. User packages under `~/.lervo/capabilities/` sit outside every repository and get no ignore file.
3. **A checkout that installed packages earlier is marked by its next migration.** When `.lervo/capabilities/` exists without an ignore file, the capability migration plan reports `packageIgnore: "pending"` and is `ready` even when no package is new. Applying it, through `lervo upgrade`, `lervo init`, `lervo project add`, or `lervo capability migrate --apply`, creates the ignore file. A plan with nothing to create and the ignore file present stays `current`.
4. **An ignore file that already exists stays as it is.** Lervo creates the file only when it is missing and never rewrites one it finds, so an owner who wants to commit packages can keep their own rule (AGENTS.md invariant 5).
5. **Old versions stay.** A hired agent binds exact package versions and hashes, and managed execution rejects a missing coordinate (ADR-0210). Pruning old generated versions could break such a binding, so it is not part of this decision.

`.lervo/capabilities.lock`, written only by `lervo capability resolve`, is outside the folder and keeps its ADR-0210 status.

## Consequences

- After a skill edit, `lervo upgrade` leaves `git status` showing only the edited skill.
- An existing checkout gets the ignore file at its next `lervo upgrade`, even when no skill changed. Package directories installed before then become ignored at the same moment.
- Files a repository already tracks under the folder stay tracked, because `.gitignore` never untracks a file. flemo's committed packages remain until its owner removes them. New versions there are no longer offered for commit.
- A fresh clone, or a host that removed the folder, starts generated skill versions again from 1.0.0. Version numbers of generated packages are therefore host-local and are not compared across hosts.

## Verification

`packages/capabilities/test/project-package-ignore.test.ts` initializes a Git repository with one loose skill, migrates it, edits it, and migrates again. `git status --porcelain --untracked-files=all` then shows only the edited skill; before this change it also showed six untracked package files. A second test starts from a checkout whose `table-check@1.0.0` was installed with no ignore file and whose skill is unchanged. Its plan is `ready` with the mark pending, applying it leaves `git status` empty, and a second apply changes nothing. Without the pending mark in the plan, that test fails. A third test shows that an ignore file already in the folder keeps its bytes.
