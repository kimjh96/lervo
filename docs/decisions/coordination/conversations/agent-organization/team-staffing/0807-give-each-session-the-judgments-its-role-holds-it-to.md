# ADR-0807: Give each session the judgments its role holds it to

Status: `accepted`
Decision date: 2026-12-09
Amends: [ADR-0209](../../../../execution/orchestration/0209-versioned-repository-role-contracts.md) (a role's `separate_semantic` checks reach the sessions of the agents that hold it)
Related: [ADR-0674](../0674-keep-the-team-visible-when-a-role-exists-in-one-worktree.md), [ADR-0728](../../../../knowledge/store/0728-carry-the-owner-rules-for-every-reply-in-the-session-system-prompt.md)

## Context

A repository role carries `checks`, each with a `method` and a `requirement`. Lervo runs `deterministic` and `project_verification` checks itself. A `separate_semantic` check is a judgment about the work, such as whether a claim is supported, so the agent doing the work has to know it.

No check reached a session. The room block named the agent, its role, and its instructions. The role's description reached the agent only as a default persona, and only when the owner had given that agent no persona. Every reviewer on this team has an owner persona, so the reviewers never saw their role's description, and the role defined no checks for them to see.

On 2026-12-09, #1591 went through three review rounds. Each round found new commands that the same per-command guard missed, and each review asked only whether the listed commands were now blocked. The adversarial-reviewer role defined one duty: reproduce a concrete failure. Nothing asked whether the change removed the class of failure.

The product owner asked for a reviewer check that returns a repeated instance as a class-level problem. The owner also ruled out guards that list bypass paths one at a time and fixes that hardcode one case at a time (rule_aef224f32b419f422573acf9).

## Decision

- **Every session of a role receives the role's judgments.** The room block gives an agent the `requirement` of every `separate_semantic` check of its resolved role, including inherited checks. It presents them as the judgments the agent's work is held to. They appear whatever instructions the owner gave the agent, because they belong to the role's contract and are not a default that the owner's words replace.
- **Checks that Lervo runs stay out of the room block.** The room block leaves out `deterministic` and `project_verification` checks, because Lervo runs them and the agent has no judgment to make.
- **The adversarial reviewer gains a class-level check.** `adversarial-reviewer` 1.1.0 adds `adversarial-reviewer.class-level-finding` (`claim_support`, `separate_semantic`).
  - When a finding is another instance of a class the change already patched, the reviewer returns it as a class-level problem. The return names the class, lists the instances found so far, and asks for a fix that removes the cause.
  - A fix that adds one listed case, pattern, or parsed program per instance does not fix the class.
  - Approval depends on whether the cause is gone, not on whether the listed instances stop failing.

## State, events, privacy, and failure meaning

- **State.** The team entry in the room block gains an optional `roleJudgments` list. When the list is empty, the room block adds nothing. No stored record changes shape. The role source changes version, so its contract hash also changes.
- **Events.** None are added.
- **Privacy.** A check requirement is repository text that the role source already holds. The room block adds no other content.
- **Failure meaning.**
  - When the role catalog cannot be read, the room block lists no judgments. In that case it already lists no role name or persona either.
  - An agent whose binding still names 1.0.0 is `role_contract_stale`, and work under it fails with `agent_role_unresolved` (ADR-0674) until the role-binding migration moves it. `lervo upgrade` runs that migration.

## Consequences

- Bora and Orin hold `adversarial-reviewer`. After their bindings move to 1.1.0, every session they start shows the class-level check. Moving them takes one `lervo upgrade` on the main checkout after the change lands.
- A role that adds a `separate_semantic` check reaches its agents through the same path, so a future role check needs no code change.
- A sibling worktree whose branch still holds 1.0.0 marks the reviewers `role_contract_stale` until the branch catches up, as ADR-0674 describes.
