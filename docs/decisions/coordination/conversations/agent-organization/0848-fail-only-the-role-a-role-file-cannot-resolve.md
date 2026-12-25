# ADR-0848: Fail only the role a role file cannot resolve

Status: `accepted`
Decision date: 2026-12-19
Amends: [ADR-0674](0674-keep-the-team-visible-when-a-role-exists-in-one-worktree.md) (a role whose evaluation bundle is invalid is listed as `role_unresolved`), [ADR-0846](../../work-records/0846-judge-the-worker-roles-checks-on-work-done.md) (decision 6 no longer fails the team listing; the release order it sets still holds)
Related: [ADR-0209](../../../execution/orchestration/0209-versioned-repository-role-contracts.md), [ADR-0491](../../../knowledge/semantics/0491-never-pin-tool-generated-files-as-assets-and-memoize-the-role-registry.md)

## Context

On 2026-12-19, Bora reviewed #1871 (pli_1ad10a0d). The installed 0.102.9 read the role files of commit 85549ecd6. `core-engineer.json` named the check category `tests`, which 0.102.9 does not know. Two failures followed:

- `lervo role validate --role core-engineer` failed with `evaluation_bundle_invalid`, as it should.
- `lervo role validate --role adversarial-reviewer` failed the same way, though that file had not changed. Listing the team failed as a whole.

The role registry resolved every repository role in one pass, and the first failure was thrown for every role. ADR-0674 kept the team visible when an agent's role did not resolve. It did not cover this case, for two reasons:

- Each role lookup failed with another role's error.
- The code `evaluation_bundle_invalid` was not one of the codes that mark an agent `role_unresolved`.

The cause is in the registry: it treated one role file's failure as a failure of every role.

## Decision

1. The registry resolves each repository role apart. A role file that cannot be read, is not valid JSON, fails the bounded source contract, or resolves to a contract whose profile or evaluation bundle is invalid fails only its own role. A role built on such a role fails with that base's reason.
2. A failure of the role directory itself still fails every role. Examples: the path is a symbolic link, there are more than 256 files, a file name is not a role ID, or a file names a built-in role. No single role owns that failure.
3. Resolving one role answers with that role's own failure, or with its contract. `listRoleContracts` and `previewRoleContracts` still need every role, so they fail with the first role that does not resolve. `lervo role list` and `lervo role validate` read them, so they still report that failure.
4. The listing of the team and of the roles a project can hire reads `readRoleRegistry`, which returns the contracts that resolve and each failure apart. `roleCatalog` in the CLI offers only roles that resolve. A role template, such as the product owner, is offered only while its own file does not fail. An agent of a role that does not resolve keeps its role ID as its role name and carries `role_unresolved` with that role's code. The ADE's `agents.list`, `agent.rename`, and `agent.status`, and the conversation's team list, use this catalog.
5. The memo of ADR-0491 keeps each failure with the contracts. A source that does not resolve no longer resolves again on every read. Contracts are still handed out as private clones. Failures are shared, since a cloned error loses its class.
6. `evaluation_bundle_invalid` joins the codes that mark an agent `role_unresolved`. The fields, privacy, and failure meaning of ADR-0674 are unchanged.
7. `roleCheckSubject` decides which move judges role checks. Only a written `done` judges them. `lervo work done --json` answers with the checks it judged, as the text answer does.

## Version skew

The session host validates `agents.list` results against the core-link document it was built with. An older session host refuses a result that carries `evaluation_bundle_invalid`. Before this change, the same checkout failed the listing as a whole. So pairing an older ADE with a newer CLI is no worse than before. A matching pair lists the team.

## Consequences

- One broken or newer role file no longer hides the team, in the terminal or in the ADE, or blocks other roles' work, hires, or checks. The first version of this decision changed only the registry: the CLI's role catalog still read every role, so the ADE's `agents.list` and `agent.rename` failed as a whole (Bora, pli_a15e2274). Decision 4 closes that.
- A failure of the role directory itself still fails the catalog. The conversation's team list and the claim holder's description fall back to role IDs then, as before.
- ADR-0846 decision 6 still holds. A role source names a new category only after every repository runs a release that reads it. Without that, the role's own agents are unresolved and get no work.

## Verification

- `packages/roles/test/repository-roles.test.ts`: a role whose bundle names an unknown category, a role built on it, and an invalid JSON file each fail alone. A sibling repository role and the built-in roles still resolve, through `resolveRoleContract` and through a resolver.
- `packages/agent-workforce/test/agent-role-resolution.test.ts`: such a role lists the team, and only its agent is `role_unresolved` with `evaluation_bundle_invalid`.
- `apps/cli/test/core-link-agent-commands.test.ts`: with one repository role failing its evaluation bundle and the product owner's file not valid JSON, `agents.list` lists the team, marks only that role's agent `role_unresolved` with `evaluation_bundle_invalid`, and offers neither failing role. `agent.rename` renames another agent.
- `apps/cli/test/work-role-checks.test.ts` and `apps/cli/test/work-owner-delegate.test.ts`: a `done` that wrote nothing, or any other move, judges nothing. The JSON answer of a `done` carries `roleChecks`.
