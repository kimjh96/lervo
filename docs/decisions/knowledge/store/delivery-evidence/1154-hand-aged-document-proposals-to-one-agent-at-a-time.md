# ADR-1154: Hand aged document proposals to one agent at a time

Status: `accepted`
Decision date: 2026-12-31
Related: [ADR-0687](../0687-keep-lervo-knowledge-in-the-lervo-store-not-the-repository.md) (proposals instead of repository writes), [ADR-1101](1101-keep-a-prompts-answer-within-what-the-provider-shows-whole.md) (what a provider shows whole), [knowledge delivery](../../../../specifications/knowledge/knowledge-store/delivery.md#the-offer), `pli_fd87f8e276db24d800787488`

## Context

Lervo keeps a reviewed fix for a repository document as a proposal, and the next pull request that touches the document applies it. One that nobody's change touches was offered, once it was 7 days old, to every agent session at its next prompt or commit. That offer had no bound, and named nobody.

- **How many.** On 2026-12-30T19:21Z the Lervo repository held 177 pending proposals, 163 of them never offered. If none is settled first, 42 are 7 days old at 2026-12-31T12:00Z and 160 at 2027-01-05T00:00Z. This is computed from the times they were stored, not observed.
- **What it would cost.** The offer of 42 has 11,631 characters, and of 160 has 45,595, in every session. Claude Code shows an answer whole up to 9,998 characters, so the longer ones would go to a file, and the gate would still record each proposal as offered.
- **What an offer brings.** Of 288 offers of a proposal to a session since 2026-12-03, the same session applied 18, declined 56, and did neither for 214. Two sessions offered the same proposal can both do the work.

## Decision

1. **One agent at a time.** An aged proposal whose document the session's change does not touch is handed to one agent, at most 5 at once. No other agent is handed the same one until 24 hours have passed since it was shown. Other agents are handed others meanwhile, so an agent that leaves its batch keeps nobody waiting.
2. **What is left is handed on.** After those 24 hours a proposal can go to the next agent that asks. Proposals never handed over come first, then the ones handed longest ago, so one that every agent leaves keeps no other waiting, and none is dropped. Among those never handed over, the ones that correct what a document says (`freshness`) come before the ones that change its wording or place.
3. **One batch in 24 hours for one agent**, whatever became of it and whichever of its sessions asks. Committing what a batch applied asks the gate again, so without this rule one agent would be drawn through all of them inside its own work.
4. **An applied proposal waits for its pull request.** One `apply` wrote is not handed over for 7 days. After that its pull request is taken as abandoned. The state keeps 1,024 applied proposals instead of 64, so a week of batches fits.
5. **A hold is taken before the text goes out, and kept only once it was shown.** It is taken under a lock, so two sessions that ask at once never get the same proposal. Unshown, it ends after 2 minutes, longer than a provider waits for a hook.
6. **One offer has a length.** It is at most 2,400 characters, and at a commit no more than the answer has left. A line is offered whole or not at all, and one left out is not recorded as offered. The same holds for proposals the session's own change touches, and the rest of those come at its next prompt or commit.
7. **A session's own change is served as before.** It is offered the proposals of the documents it touches, whoever was handed them, because it is about to change those bytes.

## Alternatives not taken

- **Open a work record for one agent.** It calls an agent, which costs a turn, for changes that are mostly rewordings. The hold gives the same single owner and time limit at a turn that runs anyway.
- **Keep offering to every session and bound only the text.** Several sessions would still do the same document.
- **Raise the age.** The wave comes later and is as large.
- **One batch at a time for the whole project.** The first version did this. One agent that leaves a proposal then stops every other for a day, and 5 a day is less than what turns 7 days old. Nari ran both for 14 days with 9 agents, 42 aged proposals at the start, and 20 more a day; the share of handed proposals an agent finishes is assumed. In no run did two agents get the same proposal within 24 hours, or one agent two batches in a day.

  | Finished | Handed over at least once, of 321 | Left after 14 days |
  | -------- | --------------------------------- | ------------------ |
  | 6%       | 70, now 302                       | 317, now 277       |
  | 31%      | 70, now 302                       | 298, now 115       |
  | 80%      | 115, now 314                      | 228, now 13        |

## Consequences

- With 9 agents at most 45 proposals are handed over a day, so 160 are handed over once in 4 days. Handing over does not finish them: when agents finish few, they pile up all the same, and `knowledge_proposal_aged` keeps the count in view.
- A proposal its agent applied by hand, because the merge conflicts, is known as applied only once the base branch holds it. A pull request open longer than 24 hours can therefore see it handed to another agent.
- An aged proposal shown to a session that touches its document is held for that session's agent too, unless an agent already has it.
- A state file that does not read is reported once as `knowledge_proposal_unchecked` and starts empty at the next write, so a proposal can then be handed to a second agent once. Two clones of one repository keep their own state and can each hand over the same proposal. An older release that writes the state drops the holds.

## Verification

- `apps/cli/test/knowledge-proposal-handing.test.ts`: 160 aged proposals and two sessions that ask at once; a batch left for 24 hours; one applied and declined; an agent's second session; the order; a week of applied proposals; a text no answer showed; an answer with room for part of the offer or none; a change that touches a document another agent was handed; and 20 touched documents over several prompts.
- **Not measured yet:** an installed build, and how many of the handed proposals agents apply.
