# ADR-0939: Start knowledge upkeep with a host's first project

Status: `accepted`
Decision date: 2026-12-24
Amends: [ADR-0469](../sync/0469-keep-background-knowledge-continuous-on-every-host.md) (a host without a reviewed delegation, what a revoked policy stops, default onboarding), [ADR-0470](../../operations/services/0470-admit-every-knowledge-resident-and-run-one-host-resident-service.md) (who installs the host resident service first), [ADR-0214](../../operations/services/0214-bounded-repository-upgrade-orchestration.md) (a `knowledge_upkeep` stage before `host_service`)
Clarifies: [ADR-0709](../conversations/agent-organization/team-staffing/0709-let-onboarding-hire-no-agent.md) (whose agents "no agent" means)
Applies: [ADR-0561](../../foundation/0561-decide-without-the-owner-cross-check-reversible-effect-notice.md) (reversible effect, notice)
Related: [ADR-0935](../../knowledge/store/move/0935-keep-a-projects-knowledge-in-the-store-from-its-start.md) (the store such a project starts with), [ADR-0643](../../execution/orchestration/0643-record-which-agents-are-lervos-own.md) (which agents are Lervo's own)

## Context

Background knowledge upkeep needs three things on a host: a continuity policy, a delegation in the project, and the host resident service. ADR-0469 adopts a policy from the first delegation someone reviewed, and "a host without a reviewed delegation adopts nothing". That rule was written for hosts that already had one. A first-time user has no delegation, never sees that word, and so gets no policy, no seeded delegation, and no service. `lervo init` returned no result for such a host and printed nothing.

On 2026-12-24, a project started on CLI 0.105.15 in an isolated home had no upkeep. ADR-0935 gives that project its store, and its last consequence names this gap.

The owner's rule is that background knowledge maintenance, including for new projects, runs automatically on the Mac in standalone mode.

Revoking the policy was also a weak way back. It stopped renewal and seeding, but the resident went on serving a project until its delegation expired, up to 30 days later.

## Decision

1. **The first project brings the policy.** When onboarding registers a project on a host with no policy file, and the checkout has no delegation, Lervo adopts a default policy with authority `owner_instruction` and reference `ADR-0939`. Reconciliation then seeds the project's delegation as ADR-0469 describes. `lervo init`, `lervo project add`, and `lervo repository register --write` do this.
2. **A delegation keeps its own path.** A checkout that already has one still adopts the policy ADR-0469 derives from it, because someone chose that scope.
3. **A policy file always wins.** Active, revoked, or invalid, it stays byte for byte as it is. A revoked or invalid one starts nothing, and onboarding names it as `continuity_policy_revoked` or `continuity_policy_invalid`.
4. **The limits are the ones already in use.** One run handles at most 3 documents, 1 MiB of source, 8 stages, and 8 provider calls. Renewal terms and the horizon are ADR-0469's defaults. `default-continuity-policy.ts` names the limits once.
5. **The scope is the documents Lervo already keeps.** `docs`, `README.md`, `AGENTS.md`, and `CLAUDE.md`, by the built-in `developer` role, with the repository's own verification suite or Lervo's default one. The provider a conversation starts with comes first, and the other one stays allowed.
6. **Onboarding installs the host resident service where it is missing.** It uses the stage `lervo upgrade --apply` uses. A stopped, outdated, or conflicting service is reported and left to `lervo upgrade`, so another CLI build's `lervo init` never replaces a running service. A service manager has one domain per account, so a run with another home or another Lervo state directory installs nothing and reports `host_service_not_account_state`.
7. **Revoking the policy stops upkeep on the host.** The policy is the host's consent, so without it the host resident serves no project, whatever its delegation says. The resident watches the policy file and stops at that change. `lervo upgrade` then treats normalization debt as having no automatic owner, and the doctor does not ask for a resident. Installing a policy starts upkeep again.
8. **The start is told.** The run that adopts the policy prints how to stop it and records an effect notice, `start_knowledge_upkeep`, with the same command as its undo. `apps/cli/src/default-host-policy-adoption.ts` adopts and tells for `lervo init`, `lervo project add`, and `lervo upgrade --apply`.
   - **A cut run's start is told later.** A run can be cut between the policy write and that notice, so adoption first writes a private record beside the policy, `knowledge-continuity-start.<policy-id>.json`. While that policy is active and its record is there, the next onboarding or `lervo upgrade --apply` tells the start and its undo.
   - **The notice goes where it can be kept.** That is the checkout whose command started upkeep, or the command's own checkout when the first is gone or cannot hold a notice. When neither can, the start is printed, stays untold, and is told again by the next command (`apps/cli/src/effect-notice.ts` answers whether it kept one).
   - **A cut run leaves nothing for good.** The policy appears whole or not at all, from a draft beside the record, `knowledge-continuity-start.<policy-id>.<uuid>.policy`. Once the policy in force has no start left to tell, the next onboarding, or the command that told it, removes every file with that prefix. Any other start belongs to a policy that can no longer be adopted. `packages/repository-knowledge-runtime/src/continuity-policy-start.ts` owns these files, and `packages/repository-knowledge-runtime/src/private-state-file.ts` lets a run whose draft was removed that way find the policy in force.
   - **`lervo project add` says it too.** It runs `lervo init` inside itself and does not show that output, so `apps/cli/src/project-add.ts` takes the start from init's result. The command prints it, and `--json` holds `knowledgeUpkeepStarted`. A project added in the ADE is told by the effect notice, not by the add's result.
9. **A failure is a finding.** Onboarding never fails the command around it. Each failure keeps its code in the result.

`lervo project add` makes a new project's first commit after onboarding, so the commit holds the default verification suite that seeding writes.

### Hosts that already have projects

`lervo upgrade --apply` gives such a host the same default policy, in a `knowledge_upkeep` stage that runs before `host_service`.

- It applies only when there is no policy file, at least one project is registered, and no registered checkout has a delegation in force. A delegation in force keeps decision 2: the next onboarding or reconciliation derives the policy from it. An expired delegation chooses nothing any more, so it does not hold the default back.
- Every other case leaves the policy as it is, and the plan names the reason: `continuity_policy_active`, `continuity_policy_revoked`, `continuity_policy_invalid`, `continuity_policy_path_unavailable`, `delegation_supplies_policy`, `no_registered_project`, `registered_projects_unresolved`, `no_project_to_start`, or `host_registry_unreadable`. None of them blocks the upgrade, because the other stages do not need the policy.
- A registered project whose folder does not resolve cannot be looked into, so whether it holds a delegation is unknown. It does not hold the default back, because one deleted folder would then keep upkeep off for good. The plan names each such folder under the stage with its reason: the folder is not there (`ENOENT`), or Lervo could not reach it, with the file system's code. `apps/cli/src/knowledge-host-repositories.ts` keeps that code. When no registered folder resolves, nothing starts and the reason is `registered_projects_unresolved`.
- A policy in force whose start was never told is `safe_apply` with the reason `continuity_start_untold`. Apply then only tells the start and its undo; the policy stays as it is.
- Apply looks again right before it writes, and never replaces a file that appeared since the plan. It then inspects the host service again, because the policy enrolls projects the plan did not count.
- The receipt and the effect notice say that upkeep started and name the command that stops it.
- The policy belongs to the host, so a repository on hold does not prevent the stage.

### Whose agents onboarding may create

ADR-0709 says that a new project starts with no agents. It removed a developer the owner never asked for. Seeding creates one agent, the Knowledge Steward, which the delegation names as its accountable parent. Its origin is `lervo`: it is outside the team, its headcount, and the sidebar. A new project still starts with no team agent.

## Consequences

- Upkeep starts with a new user's first project and spends that person's own provider quota, within the limits above and ADR-0469's budgets.
- A host whose owner revoked the policy stops its reviewed delegations too. Such an owner can install a policy again with `--no-template-seeding` and `--no-peer-seeding`, which serves the delegated projects and seeds no other.
- An older host with registered projects and no policy gets one at its next `lervo upgrade --apply`, or when its next project is added.
- A host whose only delegations are revoked or unreadable gets no policy from an upgrade: someone stopped upkeep there, or nobody can tell. Adding a project still brings it.
- A delegation in force whose parent agent is gone supplies no policy either. Such a host waits until that delegation expires, and the next upgrade then adopts the default.
- A project that was away during the adoption and holds a delegation keeps that delegation, but the host policy is then the default one and not one derived from it.
- The notice of an upgrade's adoption is kept in the checkout the upgrade ran in, not in every registered project.
- A clone that tracks a delegation whose parent agent is not on this host is not seeded again. It keeps the finding it had.

## Rejected alternatives

- **Print the install command.** It derives the policy from a reviewed delegation, which a new host lacks. It would also ask every new user for a step with no decision in it.
- **Seed without a policy.** Nothing would then hold the limits, and nothing would be there to revoke.
- **Let the revoked policy's delegations run out.** The undo of an automatic effect must stop that effect.

## Verification

- `packages/repository-knowledge-runtime/test/default-continuity-policy.test.ts`: the default's limits, and a revoked or unreadable file that stays as it is, the start left to be told, runs that race to adopt, and what a cut run leaves.
- `apps/cli/test/knowledge-continuity-onboarding.test.ts`: a first project, the next one, a checkout with its own delegation, a revoked or invalid policy, a project the host cannot register, a failing service, and a start left behind by a run that another policy overtook.
- `apps/cli/test/upgrade-knowledge-upkeep-stage.test.ts`: an upgrade that adopts the policy and then installs the service, also from a repository on hold; a revoked or invalid policy, a delegation in force, an expired or unreadable one, no project, and an unreadable registry; a start an earlier run was cut before telling, or that no checkout could keep; and a project whose folder is gone or out of reach.
- `apps/cli/test/project-add.test.ts`: the add that starts upkeep says so, and the next one does not.
- `apps/cli/test/knowledge-host-service-onboarding.test.ts`: installs once, only reports a stopped service, and stays out of another home's or state's service manager.
- In the installed product: a first project on a Mac account that never ran Lervo gets its first upkeep cycle without a command. This is not measured yet.
