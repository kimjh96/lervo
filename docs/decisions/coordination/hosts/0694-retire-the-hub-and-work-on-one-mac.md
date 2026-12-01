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
   - **ADR-0692:** the condition that the Hub reads a schema before followers activate it is removed. The readers a writer target waits for are the CLI, the knowledge host resident, and the Node. The same holds for schema 21. The Node stays as the local resident runtime (`apps/node-runtime`); only its Hub transports go.
   - **ADR-0693:** the exchange between hosts, its Hub record kind, sequence, and retention, and the gate that held delivery and recall until the exchange ran are all removed. Delivery and recall open with ADR-0693's rollout step 5. The owner's question on those Hub changes no longer applies.
4. **Owner rules about a second host.** Four owner rules assume one. Each change below rests on the owner's 2026-12-01 statement as evidence. Each can be undone with `lervo knowledge rules restore <rule-id>` and is reported in the after-the-fact notice. None of the rule wording is rewritten; changing an owner's wording goes through the owner.
   - `rule_f5f3724f` (resolve Mac and WSL conflicts by coordination, never by restricting to one host) goes dormant: there is no second host to coordinate.
   - `rule_48c0b1aa` (background knowledge maintenance prefers the always-on WSL host, with Mac failover) goes dormant. It contradicts decision 2.
   - `rule_304aa249` (new projects receive automatic knowledge maintenance on Mac or WSL) stays active. The Mac alone satisfies it.
   - `rule_53ad90c7` (sidebar footer notices) stays active. Its "Hub disconnect" clause has nothing left to report, and the ADE removes that line in its cleanup pull request. Dropping the clause from the owner's wording is offered to the owner in the learned notice.

   Each rule returns when the owner works on more than one host again.

5. **Order, each step reversible:**
   1. Sena lists every Hub dependency. Each entry names its replacement and its undo, and Orin reviews the list. The list covers:
      - code: `apps/hub`, `apps/hub-runtime`, the `hub-*` packages, and the Hub transports in `packages/sync`, `packages/conversation-control`, and `apps/node-runtime`;
      - the Mac's `owner.mode: hub` and its Hub-registered Nodes;
      - the WSL units;
      - the Hub deployment;
      - the ADE's Hub line.
   2. Before anything stops, every project a WSL `lervo-node-*` unit serves is confirmed to have a Mac checkout with a running resident. The owner decides which of those projects move to the Mac. A project that does not move has its pause reported as attention. None stops silently. A repository whose only copy is on the WSL disk, with no remote, is backed up to a recorded location before WSL stops.
   3. Every open owner-rule candidate on the Hub exchange is applied or resolved.
   4. The WSL residents stop, which ends the WSL host's lease, so two hosts never converge one project at once.
   5. The Mac switches each project to `standalone` and verifies one resident cycle per project. Convergence pauses for minutes between steps 4 and 5.
   6. The Hub service stops after a backup of its data, which is kept.
   7. The Hub code and its callers are removed in one pull request.

   Undo before step 7: restore the Hub from its backup, start it and the WSL units, and set `owner.mode: hub` again. Undo after step 7: revert that pull request and redeploy from the last tag that shipped the Hub.

## Consequences

- One Mac owns all Lervo work. A second host needs either the redesigned Hub or a store export and import.
- The ADR-0687 knowledge store rollout loses a step, and the migration (step 5) no longer waits for a Hub.
- Agent memory reaches delivery without any Hub change.
- Owner-rule candidates captured on WSL are applied before WSL stops. Nothing captured is dropped.

## Verification

- The Mac's resident health shows `standalone` ownership for every project, and convergence runs a cycle without Hub access.
- An owner rule stated on the Mac applies locally with no Hub request.
- No released CLI, resident, or ADE path calls the Hub after step 4. CI fails on an import of a removed Hub package.
- `rule_f5f3724f` and `rule_48c0b1aa` are dormant with the owner's statement as evidence, and each restore works.
- Between stopping WSL and switching the Mac, no project has knowledge commits from two hosts.
