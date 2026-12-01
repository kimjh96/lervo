# ADR-0694: Retire the Hub and work on one Mac

Status: `proposed`
Decision date: 2026-12-01
Supersedes: [ADR-0688](0688-run-one-hub-per-organization-and-place-each-agent-on-a-worker.md) (one Hub per organization, agents on workers)
Amends: [ADR-0466](../sync/0466-coordinate-cross-host-knowledge-convergence-with-a-hub-owner-lease.md) (the owner lease), [ADR-0467](../../knowledge/documents/0467-capture-owner-turns-semantically-in-the-knowledge-resident.md) (the candidate exchange), [ADR-0687](../../knowledge/store/0687-keep-lervo-knowledge-in-the-lervo-store-not-the-repository.md) (the Hub writer), [ADR-0692](../../distribution/0692-raise-the-event-writer-target-to-schema-20-for-the-knowledge-store.md) (the Hub moves first), [ADR-0693](../../knowledge/store/0693-keep-agent-memory-as-merged-entries-in-the-knowledge-store.md) (memory across hosts)
Applies: [ADR-0561](../../foundation/0561-decide-without-the-owner-cross-check-reversible-effect-notice.md) (cross-check, reversible effect, notice)

## Context

On 2026-12-01 the owner said the Hub is not really in use, that it will be rebuilt from scratch, that it can be removed entirely for now, and that work happens only on the local Mac.

The Hub still carries three things today:

- the Mac knowledge host takes its convergence owner lease from the Hub (`owner.mode: hub`, ADR-0466);
- the WSL resident exchanges owner-rule candidates with the Mac through it (ADR-0467);
- several open designs wait on it: ADR-0687's Hub writer (rollout step 3), ADR-0692's rule that the Hub reads a schema first, and ADR-0693's memory exchange between hosts.

Each of these already has a defined no-Hub path. AGENTS.md invariant 1 requires local execution to work without a Hub. ADR-0466 defines `standalone` coordination, and ADR-0467 defines capture "without a Hub".

## Decision

1. **The Hub and workers are retired.** ADR-0688 is superseded as a whole. A future Hub starts from a new decision and does not inherit ADR-0688's roles, protocol, or rollout.
2. **One host: the owner's Mac.** Every project's knowledge resident runs on the Mac with `standalone` coordination (ADR-0466), so the Mac owns convergence locally and takes no lease. Owner-rule capture follows ADR-0467's no-Hub path. No other host runs a Lervo resident for these projects.
3. **What the retired Hub's dependents become:**
   - **ADR-0687:** the store writer is the Mac's host store, the one-host-without-a-Hub row. Rollout step 3 (Hub writer, replicas, heartbeat, outbox, history merging) is removed, and the store's Hub-unreachable behavior does not apply. Store export and import stay for moving a store between hosts.
   - **ADR-0692:** the condition that the Hub reads a schema before followers activate it is removed. The readers a writer target waits for are the CLI, the knowledge host resident, and the Node. The same holds for schema 21.
   - **ADR-0693:** the exchange between hosts, its Hub record kind, sequence, and retention, and the gate that held delivery and recall until the exchange ran are all removed. Delivery and recall open with ADR-0693's rollout step 5. The owner's question on those Hub changes no longer applies.
4. **The owner's multi-host rule rests.** `rule_f5f3724f` (resolve Mac and WSL conflicts by coordination, never by restricting to one host) has no second host to govern. Lervo records it as dormant on the owner's 2026-12-01 statement through the rule lifecycle, with its undo. It returns when the owner works on more than one host again.
5. **Order, each step reversible:**
   1. Sena lists every Hub dependency: code (`apps/hub`, `apps/hub-runtime`, `packages/hub-sync`, and their callers), the Mac's `owner.mode: hub`, the WSL resident units, and the Hub deployment. Each entry names its replacement and its undo. Orin reviews the list.
   2. The Mac switches each project to `standalone` and verifies one resident cycle per project.
   3. The WSL residents stop, and the Hub service stops after a backup of its data.
   4. The Hub code and its callers are removed in one pull request.

   Undo before step 4: restore the Hub from its backup, start it, and set `owner.mode: hub` again. Undo after step 4: revert that pull request and redeploy from the last tag that shipped the Hub.

## Consequences

- One Mac owns all Lervo work. A second host needs either the redesigned Hub or a store export and import.
- The ADR-0687 knowledge store rollout loses a step, and the migration (step 5) no longer waits for a Hub.
- Agent memory reaches delivery without any Hub change.
- Owner-rule candidates captured on WSL before step 3 are applied first. Nothing captured is dropped.

## Verification

- The Mac's resident health shows `standalone` ownership for every project, and convergence runs a cycle without Hub access.
- An owner rule stated on the Mac applies locally with no Hub request.
- No released CLI, resident, or ADE path calls the Hub after step 4. CI fails on an import of a removed Hub package.
- `rule_f5f3724f` is dormant with the owner's statement as evidence, and its restore works.
