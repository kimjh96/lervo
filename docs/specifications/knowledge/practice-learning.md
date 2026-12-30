# Practice learning contract

Status: `historical`
As of: 2026-12-30

Lervo no longer learns skills from practice. [ADR-1144](../../decisions/knowledge/repository/canonicalization/patterns/1144-learn-no-skills-from-practice.md) removed it, says why, and says when to open it again. What it was to do is in [ADR-0543](../../decisions/knowledge/repository/canonicalization/patterns/0543-learn-portable-skills-from-practice-in-the-knowledge-resident.md).

This page keeps what outlives it: the events an old store may hold and the records on the host.

## Events that are still read

No release writes these since ADR-1144. Their schemas stay in `packages/schemas/src/practice-event.ts` and their payload checks in `packages/event-contract/src/practice-payload.ts`, so a store that holds one is still read in full. They need event schema 8.

- `learning.observation.recorded`: one observed turn, by digests.
- `knowledge.skill_candidate.proposed`: `candidateId`, `practiceDigest`, `workDigests`, `overlap` (`new | partial_overlap | conflict`), `targetSkill` or null, `draftHash`, `occurredAt`.
- `knowledge.skill_candidate.resolved`: `candidateId`, `decision`, `reasonCode`, `reviewerAgentId`, `reviewedDraftHash`, `catalogDigest`, `occurredAt`.
- `knowledge.skill.usage_assessed`: `skillName`, `versionHash`, `usageState`, `observedTurns`, `coverage`, `occurredAt`.
- `knowledge.skill.retired`: `skillName`, `versionHash`, `retirementCommit`, `occurredAt`. It is recorded only after the removal commit lands on the integration target. A pending retirement is a candidate state, not this event.

They carry identifiers, hashes, digests, and published skill paths only, never work text.

## Records on the host

`.lervo/state/knowledge/practice/` holds the records of observed work an earlier release collected, as Git-ignored files with mode 0600 in folders with mode 0700. Nothing reads or writes them, and Lervo does not delete them. ADR-1144 gives their number and why they are kept. The daily budgets of the calls that learned skills stay the same way in `~/.lervo/state/knowledge-provider-admission/practice-budgets.sqlite`.
