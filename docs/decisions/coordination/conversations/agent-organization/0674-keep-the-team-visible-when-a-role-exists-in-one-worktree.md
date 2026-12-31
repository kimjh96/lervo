# ADR-0674: Keep the team visible when a role exists in one worktree

Status: `accepted`
Decision date: 2026-11-29
Amends: [ADR-0662](team-staffing/0662-let-a-lead-shape-the-projects-roles-and-name-hires-like-people.md) (where a role change in a linked worktree writes), [ADR-0209](../../../execution/orchestration/0209-versioned-repository-role-contracts.md) (an agent whose role does not resolve is listed, not fatal to the list)
Amended by: [ADR-0848](0848-fail-only-the-role-a-role-file-cannot-resolve.md)
Related: [ADR-0633](../../../execution/providers/hooks/0633-record-a-linked-worktree-in-its-registered-repository.md)

## Context

On 2026-11-29 every agent of axli disappeared from the ADE for five minutes.

- 19:30:16 KST: an axli agent in a linked worktree ran `lervo role add`. The command writes to the checkout it runs in, so `.lervo/roles/learning-engineer.json` was written into that worktree only.
- 19:30:20: it hired Sena into the agent registry, which every checkout of a repository shares in Git's common directory.
- From 19:32:29: every `listAgents` read from another checkout failed with `role_not_found`. A checkout resolves roles from its own `.lervo/roles/` and, in a linked worktree, from the main checkout's, never from a sibling worktree's. One agent's unresolved role failed the whole registry read, so the ADE sidebar showed no agents.
- 19:35:24: someone copied the file into the main checkout, and the failures stopped.

Two defects combined: a role was written where only one checkout could read it, and one unresolvable agent hid the whole team.

## Decision

### A role change in a linked worktree writes to the main checkout

- **Scope:** `lervo role add|edit|remove`, the core link's `role.add`, `role.edit`, and `role.remove`, and a hire that writes a template role resolve the checkout's roots as ADR-0633 does.
- **Linked worktree whose main checkout is a Lervo repository:** the role source is written to the main checkout, which is registered on this host or keeps its event store. Every checkout of the repository resolves the role from there.
- **Main checkout or single checkout:** writes to itself, as before.
- **Any other linked worktree:** fails with `role_checkout_unavailable` and writes nothing, because writing the role into that worktree alone is what hid axli's team. A hire there fails the same way only when it would have to write a template role that does not resolve yet. This covers:
  - a worktree whose main checkout is neither registered nor keeps a store;
  - a worktree for which Git names no main checkout;
  - a live worker workspace, whose changes integrate through review.
- **Files written:** in the main checkout's files, a role change writes only `.lervo/roles/<role-id>.json`. Its effect notice and the source kept for undo go to the main checkout's ignored Lervo data, where ADR-0633 already records a worktree's evidence.
- **Validation:** validation and the binding refresh of an edit use the main checkout.
- **Conflicts:** a role ID or name that either checkout already names is taken: `role_exists` or `role_name_conflict`. An add never overwrites a source already in the main checkout. An edit or a remove whose source changed after it was read fails with `role_contract_stale` and writes nothing.
- **No worktree copy of an added role:** the worktree's own copy would win over the main checkout's there, and the next edit from another checkout would leave it stale, so that worktree would fail its agents' bindings.
- **Existing worktree copy from its commit:** when its bytes matched the main checkout's source, it follows the change: an edit replaces it and a remove deletes it, so the branch carries the change. A copy that differs is the branch's own change, and it stays.

### An agent whose role does not resolve is listed as `role_unresolved`

- `listAgents` verifies each agent against its role contract and capability binding. If the reading checkout cannot verify an agent, the read returns that agent with a `roleResolution` field instead of failing. Every other agent is listed as before.
- **Name:** `role_unresolved`, carried as `roleResolution: { status: "unresolved", code }` on the listed agent and on the core link's `agents.list` summary.
- **Required fields:** `status`, always `unresolved`, and `code`, a stable reason. The agent keeps its stored `roleId`, `roleVersion`, and `roleContractHash`. The codes are:
  - `role_not_found`: the role is missing in this checkout.
  - `role_profile_invalid`: the checkout's role sources are invalid.
  - `role_contract_stale`: the role resolves, but the agent's binding names another version or contract hash, such as in a sibling worktree whose commit holds an older copy.
  - `capability_binding_stale`: the agent's capability binding no longer matches its role's permissions or the installed packages, or a package it names is missing here.
- **Privacy:** the state names only the role ID already on the agent and a fixed code. It carries no file path and no error message. It is a read-time projection: the registry never stores it, and a read ignores one that was stored.
- **Failure meaning:** the agent is shown and nothing more. The checkout cannot verify its binding, so it grants nothing under that role:
  - No work is assigned to it. Every assignment reaches an agent through a claim, and claiming, a managed run's execution authority, widening a conversation lease, and recording or acknowledging a handoff fail with `agent_role_unresolved`.
  - No session is launched for it. Starting a conversation with it, joining it to one, and reopening its session fail with `agent_role_unresolved` before any worktree or provider process is made.
  - Commands that resolve the role themselves, such as organization authority, fail with the role's own code.
  - Listing, display, pausing, resuming, retiring, renaming, marks, and moving the agent to a role that resolves need no contract and still work. A change to another agent writes the unresolved agent's record back unchanged.
- **Stale bindings:** a stale binding of a role that does resolve (`role_contract_stale`) and a drifted capability binding (`capability_binding_stale`) are listed states, not failed reads. The role-binding migration still repairs both; until it does, work under that agent fails with `agent_role_unresolved`.
- **Legacy records:** a legacy record without a role version that the current built-in contract cannot bind still fails the read with `workforce_state_invalid`. It is invalid stored state that the upgrade repairs, not a checkout's view of a valid binding.

## Consequences

- A role added in an ADE workspace resolves at once in the main checkout and every sibling worktree, and a hire there is visible to the whole team.
- If a role source goes missing, the ADE still lists the team. The affected agent shows the reason, and only work under its role stops.
- A role added from a linked worktree is an uncommitted file in the main checkout until someone commits it. The main checkout already holds template roles the same way.
- A sibling worktree whose commit holds an older copy of an edited role still resolves that copy until its branch catches up. Until then it lists the whole team, with the role's agents marked `role_contract_stale`, and work under them fails there.
- `listAssignments` still fails as a whole when a live assignment's role does not resolve. Making assignments degrade the same way is a separate follow-up.
