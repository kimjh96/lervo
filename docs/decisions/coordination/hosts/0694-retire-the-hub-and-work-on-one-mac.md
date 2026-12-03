# ADR-0694: Retire the Hub and work on one Mac

Status: `accepted`
Decision date: 2026-12-01
Supersedes: [ADR-0688](0688-run-one-hub-per-organization-and-place-each-agent-on-a-worker.md) (one Hub per organization, agents on workers)
Amends: [ADR-0466](../sync/0466-coordinate-cross-host-knowledge-convergence-with-a-hub-owner-lease.md) (the owner lease), [ADR-0467](../../knowledge/documents/0467-capture-owner-turns-semantically-in-the-knowledge-resident.md) (the candidate exchange), [ADR-0469](../sync/0469-keep-background-knowledge-continuous-on-every-host.md) (Hub host records, publication only in Hub mode), [ADR-0471](../sync/0471-keep-cross-host-knowledge-ownership-safe-when-hub-coordination-fails.md) (unproven Hub coordinates), [ADR-0473](../../knowledge/documents/0473-publish-knowledge-within-its-write-scope-and-never-rewrite-a-tool-generated-document.md) (publication only for a proven Hub), [ADR-0656](../sync/knowledge-ownership/0656-maintain-a-project-without-its-own-hub-credential.md) (read-only without an own credential), [ADR-0602](../../knowledge/maintenance/0602-wait-on-change-tokens-and-guard-idle-timers.md) (state the Hub pushes), [ADR-0687](../../knowledge/store/0687-keep-lervo-knowledge-in-the-lervo-store-not-the-repository.md) (the Hub writer), [ADR-0692](../../distribution/0692-raise-the-event-writer-target-to-schema-20-for-the-knowledge-store.md) (the Hub moves first), [ADR-0693](../../knowledge/store/0693-keep-agent-memory-as-merged-entries-in-the-knowledge-store.md) (memory across hosts)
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
   - **ADR-0687:** the store writer is the Mac's host store, the one-host-without-a-Hub row. Rollout step 3 (Hub writer, replicas, heartbeat, outbox, history merging) is removed, and the store's Hub-unreachable behavior does not apply. Store export and import stay for moving a store between hosts. Condition 1 stays as written: the gate reads only the local store and never waits for a Hub. With one host the local version is the newest, so the gate records `versionVerification: verified`; `unverified` stays in schema 20 for a future Hub.
   - **ADR-0692:** the condition that the Hub reads a schema before followers activate it is removed. The readers a writer target waits for are the CLI, the knowledge host resident, and the Node. The same holds for schema 21. The Node stays as the local resident runtime (`apps/node-runtime`); only its Hub transports go.
   - **ADR-0466, ADR-0467, ADR-0469, ADR-0471, ADR-0602:** amended, not superseded, because each defines a no-Hub path this decision keeps. Gone are Hub mode and its owner lease, the candidate exchange, Hub host records, peer adoption, the Hub permission, migration to Hub mode, unproven coordinates, the Hub long-poll `knowledge` topic, Hub presence as liveness, and the Hub cursor in history checks. Staying are `standalone` coordination, capture without a Hub, delegation continuity, the doctor, local change tokens, presence sockets, and the idle-timer guard.
   - **ADR-0469 and ADR-0473, publication:** a host that owns the repository, proven Hub or `standalone`, probes and keeps publication settings. Until now only a proven Hub host did, so a `standalone` owner committed knowledge that never reached a pull request. A host held read-only on unproven coordinates still gains none.
   - **ADR-0471 and ADR-0656, candidates:** only a project's own credential (its Node, or its `nodes/<projectId>` configuration or token) coordinates it through a Hub, whatever its `dataPolicy.hubSyncEnabled`. A Hub other checkouts use, offered with an `absent` token, and a configuration an earlier release pinned to another project's token no longer hold a host read-only. A Hub configuration Lervo wrote becomes `standalone` at the first reconciliation that finds no candidate, keeping its `hostId` and publication setting, so removing a host's Hub sources retires the Hub there. An own configuration whose token is missing stays unproven. This drops ADR-0656's guard that kept such a host read-only because another host might hold the lease, and ADR-0471's guard that kept a proven Hub configuration when its sources briefly could not be read: such a host now turns `standalone` at once. With one host both risks are accepted, but a release with this rule never runs on a host while a WSL resident can still converge (step 5). An own Hub whose probes all fail still leaves the configuration unchanged.
   - **ADR-0693:** the exchange between hosts, its Hub record kind, sequence, and retention, and the gate that held delivery and recall until the exchange ran are all removed. Delivery and recall open with ADR-0693's rollout step 5. The owner's question on those Hub changes no longer applies.
4. **Owner rules about a second host.** Four owner rules assume one.
   - `rule_48c0b1aa` (WSL first, Mac failover), `rule_f5f3724f` (resolve Mac and WSL conflicts by coordination, never by restricting to one host), and `rule_304aa249` (maintenance on Mac or WSL) are replaced by owner rule `rule_93b79e19`, captured from the owner's 2026-12-01 statement: until the Hub is rebuilt, Lervo runs on one Mac, the Hub, workers, and the WSL host are retired, and knowledge maintenance, new projects included, runs `standalone` on the Mac and still publishes pull requests. Its `replaces` names all three, and the replacement is undone like any other.
   - `rule_53ad90c7` (sidebar footer notices) stays active. Its "Hub disconnect" clause has nothing left to report, and the ADE removes that line in its cleanup pull request. Dropping the clause from the owner's wording is offered to the owner in the learned notice.
   - The duplicate candidate `rule_910e4b50` replaces nothing. It added one sentence the owner stated on 2026-12-01: new work is not designed around exchange between hosts until the Hub is rebuilt. On 2026-12-01, owner-rule intake stored `rule_b55c6d92` with the text of `rule_93b79e19` plus that sentence, and both earlier rules were retired, so one rule carries this decision.

5. **Order, each step reversible:**
   1. Sena lists every Hub dependency. Each entry names its replacement and its undo, and Orin reviews the list. The list covers:
      - code: `apps/hub`, `apps/hub-runtime`, the `hub-*` packages, and the Hub transports in `packages/sync`, `packages/conversation-control`, and `apps/node-runtime`;
      - the Mac's `owner.mode: hub` and its Hub-registered Nodes;
      - the WSL units;
      - the Hub deployment;
      - the ADE's Hub line.
   2. Before anything stops, every project a WSL `lervo-node-*` unit serves is confirmed to have a Mac checkout with a running resident. The owner decides which of those projects move to the Mac. A project that does not move has its pause reported as attention. None stops silently. A repository whose only copy is on the WSL disk, with no remote, is backed up to a recorded location before WSL stops. Every WSL checkout is also checked for work that exists only there, with `git status --porcelain`, `git stash list`, and `git log --branches --not --remotes`; anything found is reported in the conversation and kept before WSL stops.
   3. Every open owner-rule candidate on the Hub exchange is applied or resolved. `rule_93b79e19` is on `main` as a `Lervo Knowledge` commit, and the three rule files it replaces are gone, because the WSL owner applies it and no owner is left to apply it once WSL stops.
   4. The WSL residents stop, which ends the WSL host's lease, so two hosts never converge one project at once. WSL's Hub coordinate sources stay in place while any WSL resident can run, so a WSL host never derives `standalone`. Stopping a WSL service stops it only.
   5. The Mac switches each project to `standalone` and verifies one resident cycle per project. Convergence pauses for minutes between steps 4 and 5. The Mac first runs a release that publishes from a `standalone` owner and applies the candidate rule of decision 3. Before that release is tagged, both host followers are pinned to the current release (`lervo host upgrade --follow --pin <tag>`) and the pin is confirmed on each host: on either host the release would turn a checkout without its own credential `standalone` while WSL still holds the Hub lease. Only after step 4 is the Mac unpinned; WSL stays pinned until its units stop. The switch backs up and removes the Mac's Hub coordinate sources (`nodes/<projectId>/config.json` and the Hub operator entry), then runs `lervo upgrade`, so derivation chooses `standalone` itself. A hand-edited configuration would become operator-owned and stop being maintained. The step completes for a project when its verdict is `role: owner` and its publication is `configured`, or `unavailable` with its cause. Up to one lease lifetime can pass first, because WSL's last knowledge commit leaves the Mac `contended` until then.
   6. The Hub service stops after a backup of its data, which is kept.
   7. The Hub code and its callers are removed in one pull request.

   Undo before step 7, once the Hub has stopped: the owner says to go back first, and a new owner rule replaces `rule_b55c6d92`. Pin the Mac's follower to the installed tag, hold every project, and check that the WSL units and follower are disabled. Then start the Hub from its backup. A project at event format 21 stays `standalone` on the Mac until a copy test shows that the Hub from the last tag reads 21 and this is decided again. The old Node of argo never starts after the raise to 21, whatever is decided. Restore the backed-up Hub coordinate sources of the projects that may go back (lervo and argo, unless that rule keeps them), and never put back a Node that cannot read its project's event format. In each restored project, still held, run `lervo knowledge convergence delegation seed`, so derivation chooses Hub mode itself; `lervo upgrade` skips a held project. Release the holds and run `lervo upgrade`. WSL units start only when the Mac holds a lease for each restored project, with the verdict `role: owner` in mode `hub`, because `seed` can write Hub mode without reaching the Hub. Only the units of flemo, shiflo, plen and digimon start, one at a time, after the WSL checks. The WSL units of axli, lervo and argo stay disabled, because the Mac runs those projects and a `standalone` Mac does not ask the Hub. Editing the configuration by hand would leave it operator-owned. Undo after step 7: the same, with two steps added between the holds and the Hub start. Stop every Node, because one from the removal release always chooses `standalone`, and revert that pull request or redeploy from the last tag that shipped the Hub. The steps are in [Undo](hub-removal/undo.md).

## Consequences

- One Mac owns all Lervo work. A second host needs either the redesigned Hub or a store export and import.
- The ADR-0687 knowledge store rollout loses a step, and the migration (step 5) no longer waits for a Hub.
- Agent memory reaches delivery without any Hub change.
- Owner-rule candidates captured on WSL are applied before WSL stops. Nothing captured is dropped.

## Verification

- The Mac's resident health shows `standalone` ownership and configured publication for every project, and convergence runs a cycle and opens its knowledge pull request without Hub access.
- An owner rule stated on the Mac applies locally with no Hub request.
- No released CLI, resident, or ADE path calls the Hub after step 7. CI fails on an import of a removed Hub package.
- `rule_b55c6d92` is delivered in place of `rule_48c0b1aa`, `rule_f5f3724f`, `rule_304aa249`, `rule_93b79e19`, and `rule_910e4b50`.
- Between stopping WSL and switching the Mac, no project has knowledge commits from two hosts.
