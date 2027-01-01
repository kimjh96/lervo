# ADR-1213: Finish a convergence round after its layout plan, and write no plan an agent declined

Status: `accepted`
Decision date: 2027-01-01
Amends: [ADR-0901](../0901-give-way-before-a-convergence-turn-repeats-a-stage.md) (a turn gives way before every stage it already ran)
Amends: [ADR-1015](../1015-park-a-plan-with-user-owned-bytes-inside-the-assessment-stage.md) (only a plan with user-owned bytes is parked inside the assessment stage)
Amends: [ADR-1059](../../cycle-observation/1059-keep-where-convergence-stands-when-an-upgrade-ends-its-turn.md) (a carried observation shows its debt as if it were counted now)
Amends: [ADR-0811](../../../../execution/applications/0811-keep-convergence-while-the-resident-only-changes-activity.md) (a state read again keeps the debt counts of the last cycle)
Related: [ADR-0687](../../../store/0687-keep-lervo-knowledge-in-the-lervo-store-not-the-repository.md), [ADR-0871](../../../repository/canonicalization/scope/0871-let-normalization-debt-reach-its-own-stages-without-canonical-assessment.md), [ADR-0912](../../../repository/entrypoints/0912-rebind-the-instruction-bridge-in-the-change-that-rewrites-its-entrypoint.md), [ADR-1161](../../../semantics/normalization/1161-pace-normalization-by-the-proposals-agents-have-not-seen.md), `pli_02fe48e6`

## Context

The `lervo` repository applied its last batch of normalized documents at 2026-12-30T07:42Z. Every later turn ended before one. The stage records, their artifacts, and the host log of the Mac up to 2027-01-01T09:00Z show why:

- **A knowledge view wrote an old line into `AGENTS.md`.** The last line of the route block says where the owner rules are, and it followed the repository's `knowledge.authority`. A view works under `repository` authority although its checkout's rules are in the store. So every layout plan there replaced the store's line, which `main` has held since 2026-12-03, with the earlier one. Agents declined the proposal four times, last at 2026-12-30T14:11Z.
- **A declined plan came back.** While the proposal waited, the view started from it and the plan had nothing to do. Once it was declined, the view started from the committed bytes and the same plan was due for every obligation. It was applied in five of the five rounds that got past discovery since: 2026-12-30 at 15:37, 18:43, 22:40, and 23:10, and 2027-01-01 at 07:53.
- **An applied plan ended the turn.** The stage that applies a plan ends with the assessment still to do. The turn took that for a second round and gave way to another repository, and one nearly always waits. The next commit superseded the obligation, so the next turn applied the plan again. The stage took 626 seconds on 2027-01-01, 79 of them on a processor.
- **Stages without work cost time too.** With nothing to assess, `assessment`, `canonical_review`, and `canonical_integration` each looked at the repository only to record that. On 2026-12-30 they took about 2 minutes at 07:24Z and 6 to 7 minutes at 09:39Z.

Six other turns, from 2026-12-31T02:54Z to 2027-01-01T01:57Z, ended inside their discovery after 801 to 1,504 seconds. CLI 0.111.12 follows only what changed there ([ADR-1188](../../cycle-observation/1188-follow-only-what-changed-in-the-residents-discovery.md)). Its one turn so far took 540 seconds.

The status meanwhile repeated 1,393 waiting documents, counted at 2026-12-30T23:07Z. Obligations opened later had counted 1,446 and 1,520.

## Decision

1. **The route block follows the checkout.** Where the owner rules are is decided by the repository's authority, or by the checkout a view belongs to. `packages/repository-knowledge/src/owner-rule-home.ts` answers it for the three plans that write the block: `packages/repository-knowledge/src/compiler.ts`, `packages/repository-knowledge/src/repository-layout-migration.ts`, and `packages/repository-knowledge/src/instruction-bootstrap.ts`.
2. **Making the repository ready is no round.** A stage that applied a plan and still has its own work to do says `madeReady`, and the turn does not count it as run. It then goes on with the same stage, whoever waits. An upgrade and the 20-minute bound still end it between any two stages, and a turn still runs at most eight.
3. **A plan that an agent declined is parked inside the stage**, with the reason `proposal_declined`, and the stage goes on to assess. That holds only when the plan consists of updates and every one was declined for the same committed bytes and the same new text. A bridge record follows its entrypoint and is not asked about. Other text, other committed bytes, or one change that nobody declined, and the plan is applied and proposed. `packages/repository-knowledge-runtime/src/lifecycle-plan-declined.ts` decides it, and `packages/repository-knowledge-runtime/src/lifecycle-plan-parking.ts` keeps the plan parked.
4. **An assessment with nothing to assess ends the canonical stages with it.** From its one look at the repository it records a receipt for each of the three, and normalization is next. An obligation still ends with a receipt of every stage. `packages/repository-knowledge-runtime/src/stage-receipt.ts` writes them.
5. **What did not count says so.** A carried observation, a state read again between cycles, and an observation older than 15 minutes in the status have `debtCounts: null`. `lastCountedDebt` stands beside it with the newest count, that of the observation, of an obligation opened since, or of the scan that opened the turn when its closing scan gave way, and the time it was made. The status opens no event store, so it names the count of its observation. `packages/repository-knowledge-runtime/src/convergence-reobservation.ts` reads the state between cycles.

### Alternatives

- **Give `lervo` more time, or let the others wait longer.** The turn did the same work again each time, so more of it would have ended in the same place.
- **Keep the obligation when the repository moves.** Its stages are bound to one snapshot, and what they would write must be checked against present bytes.
- **Park every plan whose kind was declined once.** A later plan with other text would never be proposed.
- **Correct the line in `main` by taking the proposal.** It names a folder that no longer exists.

## States, privacy, and failure meaning

- `madeReady` is part of a stage's result in memory. It is not recorded.
- `proposal_declined` is a new reason of a parked lifecycle plan. Its rationale holds the paths of the plan, up to the same bound as for `user_owned_content`, and nothing else. The plan is due again when the committed bytes or Lervo's own text change.
- `lastCountedDebt` has `countedAt` and the four `debtCounts`. It is present only while `debtCounts` is `null`. Without both, nothing was ever counted, and the debt is unknown, never zero.
- A store that cannot be read fails the stage. It is never taken for a store without declined proposals.

## Consequences

- The turn that applies a plan can now spend the provider calls it is allowed, where it used to end.
- The debt does not fall faster than agents take proposals. ADR-1161 stops normalization while 20 of its proposals wait that no agent was shown, and a batch holds at most three documents. This change lets a turn reach its batch and no more.
- **A repository with a declined plan does not reach `current`.** Its obligation does everything else and then rests at `attention_required` with `knowledge_sources_parked` and a lifecycle debt of 1, as for every other parked plan. That is the truth of it: the file differs from what Lervo would write, and an agent wants it so. The attention asks nobody for work, and its remediation in `apps/cli/src/knowledge-continuity-remediation.ts` says so. It lifts when the committed file is one the plan leaves alone, or when Lervo's own text changes. Calling the repository `current` instead would hide the difference from the next agent that looks for it.
- A structural migration that final verification plans is not compared with declined proposals. It comes after the batch is applied, so it holds no batch back.
- A repository whose `AGENTS.md` still has the earlier line under store authority gets one proposal to replace it.

## Verification

- `packages/repository-knowledge-runtime/test/convergence-moving-repository.test.ts`: another repository always waits, a commit lands before every turn, and the same layout plan is due in every turn. A batch is applied within three turns.
- `packages/repository-knowledge-runtime/test/lifecycle-plan-declined.test.ts`: the view keeps the store's line, and what counts as a declined plan, with a real store, view, proposal, and decline.
- `packages/repository-knowledge-runtime/test/document-route-move-authority.test.ts`: a declined plan is parked without a provider call or a write, and the stage goes on.
- `packages/repository-knowledge-runtime/test/canonical-assessment-empty.test.ts`: one look at the repository, three receipts, and normalization next.
- `packages/repository-knowledge/test/knowledge-convergence-owner.test.ts`: who ends a turn after a stage that made the repository ready, and who does not, and which count a turn names when its closing scan gives way.
- `packages/repository-knowledge-runtime/test/upgrade-priority-yield.test.ts`: every stage of a turn, with and without another repository waiting.
- `packages/repository-knowledge/test/knowledge-convergence-uncounted.test.ts`, `packages/repository-knowledge-runtime/test/convergence-scan-abandoned.test.ts`: which count is the newest, and that none is shown as the present one. `packages/repository-knowledge-runtime/test/convergence-reobservation.test.ts`, `packages/repository-knowledge-runtime/test/maintenance-status.test.ts`, and `packages/repository-knowledge-runtime/test/normalization-backlog.test.ts` cover the readers.
- After a release holds this: whether `lervo` applies a batch, how long its turn takes, and the count the status shows. Not measured yet.
