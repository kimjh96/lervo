# ADR-0543: Learn portable skills from practice in the knowledge resident

Status: `accepted`
Decision date: 2026-10-31
Implements: [background reusable-practice learning](../../../../../roadmap/knowledge/background-practice-learning.md)
Amends: [ADR-0458](../../../../execution/orchestration/improvement/0458-learn-from-single-observations-and-run-standing-autonomy.md) (portable-skill entry), [ADR-0467](../../../documents/0467-capture-owner-turns-semantically-in-the-knowledge-resident.md) (capture input and output)
Amended by: [ADR-1109](1109-bound-a-practice-call-by-its-evidence-and-reserve-its-tokens.md) (the 32 KiB bound counts the evidence, and the budget reserves estimated tokens)

## Context

Lervo took Hermes's strength of learning from experience, but with evidence, review, and measurement ([Hermes differentiation](../../../../../research/lervo-product-positioning-and-verified-improvement/product-lessons/hermes-differentiation.md)). The first implementation never produced a skill:

- Across six repositories, the development-pattern pipeline recorded six observations, all from 2026-08-25 to 2026-09-03, and promoted no portable skill.
- It relied on an agent declaring a pattern at the end of a turn, gated by two independent verified source groups and exact contracts. Ordinary work never met that gate. [ADR-0533](0533-remove-the-development-pattern-pipeline.md) removes it.
- ADR-0458's single-observation candidates were decided but never built. No code records `learning.observation.recorded`.
- Nothing measured whether any skill was used. In `axli`, the hand-written `eli5` skill was not invoked in the 20 most recent Claude Code sessions.

Most owner turns are short directives in Korean, such as "implement it" or "continue". The reusable knowledge is in what the agent did, not in what the owner said. A design that waits for the owner to teach a procedure would produce almost nothing.

[ADR-0467](../../../documents/0467-capture-owner-turns-semantically-in-the-knowledge-resident.md) instruction capture already runs in the background. It queues each owner prompt with the preceding agent reply and assesses meaning with one no-capability provider call per turn. ADR-0542 records native skill invocations at `Stop`.

## Decision

Skills are learned in the knowledge resident from completed work, reviewed by an independent agent, materialized under the delegation's write scope, and re-evaluated by observed use. No turn declaration is involved, and the owner is not a review queue.

### Observe completed work, not only owner teaching

At `Stop`, the hook queues a bounded work record for the closing turn next to the ADR-0467 capture queue:

- the last assistant reply, up to 16 KiB;
- the turn's steps from the provider transcript: tool kinds, normalized executable identifiers for shell commands without arguments, repository-relative paths, and each step's success or failure where the transcript records it;
- repository revisions before and after, and content hashes of changed files at that time;
- verification outcomes observed in the turn, such as test or check commands and their exit status;
- a work digest: the hash of the provider session digest, turn digest, both revisions, and the transcript entry identifiers. A repeated `Stop` for the same turn has the same digest and is recorded once.

The next owner turn's capture call receives that work record with the owner's prompt. One provider call returns two independent fields:

- `captureClass`, unchanged from ADR-0467, for durable instructions, corrections, and decisions;
- `practice`: null, or a reusable procedure. A procedure has a goal, when to use it and when not to, inputs and preconditions, steps, how to confirm success, when to stop, and which parts are verified or only assumed.

If no owner turn arrives within 30 minutes, the resident assesses the work record alone in a practice-only call, under the skill-learning budget. The owner's input is never required.

When it arrives, the owner's reply counts as evidence. Acceptance, correction, or a request such as "make that a skill" changes confidence, not eligibility. A practice extraction failure never fails rule capture. Task-scoped one-off work returns `practice: null`.

A single completed, observed turn is enough for a candidate, as ADR-0458 requires. A turn whose outcome was not observed, or failed, cannot become a verified procedure; at most it is recorded as `verification_unavailable`.

### Evidence lasts until review

At assessment, a turn with a practice keeps a sanitized evidence bundle: the procedure fields, the step list, the outcome, the file hashes, and excerpts of the reply and of cited files. The stored and hashed work uses the same read-scope projection as assessment. Secret JSON values and secret text are removed before storage and checked again before provider calls. Each call revalidates current read authority. The bundle stays on the observing host until materialization or rejection, or for 7 days. Accepted review keeps the evidence while materialization is pending. A catalog change invalidates approval and permits another draft and review against the retained evidence. Review runs on the observing host against that bundle. Other hosts receive only the draft, hashes, and the resolution. A candidate not materialized or rejected within 7 days expires with `assessment_expired`.

### Shapes rank, they do not gate

Each work record also stores a practice shape: the ordered step kinds and normalized executables. Shapes are local, deduplicated by work digest, and kept for 30 days in a bounded store. A repeated shape raises a candidate's priority and confidence. It never creates a candidate by itself and is never required.

### Cover, extend, or propose

Before drafting, the resident compares the practice with installed skills and applied rules:

- `already_covered`: no change.
- `partial_overlap`: a delta proposal for the overlapping skill.
- `conflict`: held as `unresolved` with both sources.
- `new`: a new skill draft.

Lervo changes only skills it generated and that nobody has edited since. It records the expected current hash and refuses to write if the file changed. A hand-written, external, or edited skill is never modified; Lervo records a proposal for it instead.

### Draft and independent review

The resident drafts one `SKILL.md` in the Agent Skills format: `name`, `description`, then the procedure fields above. The draft is at most 8 KiB, cites only repository paths that exist at the observed revision, and declares no tools or permissions.

An independent reviewer agent decides. The reviewer runs in a separate session and agent identity from the drafter; using the other admitted provider is an additional safeguard, not the guarantee. It checks:

- when to invoke the skill and when not to;
- what practical knowledge it adds beyond existing rules and skills;
- that inputs, preconditions, success confirmation, and stop conditions are present;
- that verified steps and assumptions are distinguished;
- grounding in the work record, no secret or host-specific value, and no granted capability.

A review binds the draft hash, the work-record evidence hashes, the target file's current hash, and the rule and skill catalog digest. Rejections carry a reason:

- `not_reusable` and `duplicate` close the observation.
- `incomplete` and `ungrounded` allow one redraft when new evidence for the same practice arrives.

### Authority

Each effect has its own authority:

| Effect                                                                   | Authority                                                                                                                                                                                                                  |
| ------------------------------------------------------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Capture, drafting, and review                                            | The convergence delegation's read and provider budget.                                                                                                                                                                     |
| Writing `.agents/skills/<name>/SKILL.md`                                 | The delegation's write scope. It must include `.agents/skills` in `normalizationRoots`, under [ADR-0473](../../../documents/0473-publish-knowledge-within-its-write-scope-and-never-rewrite-a-tool-generated-document.md). |
| Creating `.claude/skills/<name>` as a link to the portable skill         | Only when `.claude/skills` is in the delegation's write scope, the link is new, and no user-owned entry exists at that path.                                                                                               |
| Committing on the integration ref and opening the knowledge pull request | The existing publication delegation.                                                                                                                                                                                       |
| Merging                                                                  | The owner's normal merge, as for every knowledge output.                                                                                                                                                                   |

When a required root is missing from the delegation, the candidate waits with `publication_authority_missing`. That root is proposed through the existing scope-change decision, once for all waiting skills. Codex discovers `.agents/skills` on its own, so no Codex link is created.

### Keep, re-evaluate, or retire by observed use

ADR-0542 observations and managed-run `skill.invoked` receipts are combined, each keeping its evidence level. Every skill version has one usage state:

- `used`: an invocation was observed since the version was exposed.
- `unused_with_coverage`: no invocation, while invocations were observable for every provider and host that ran turns in the repository.
- `unknown`: any provider, host, or surface without coverage, or exposure not yet confirmed.

The window starts when the version is confirmed exposed. Exact provider load evidence confirms exposure. Exact file presence on the integration target followed by an observed turn also confirms exposure where native loading is unobservable. Invocation is separate from exposure. Usage aggregates (counts, last observed time, coverage) are exchanged per host.

A Lervo-generated skill that is `unused_with_coverage` for 30 days after at least 20 observed turns is re-evaluated by the reviewer agent. The reviewer also weighs how often its trigger situation occurred in observed work. A skill for a rare task, such as a quarterly release, is kept. The reviewer may retire it, through the same write and publication path. `unknown` never leads to retirement. A hand-written skill is never proposed for removal on missing observation; only `unused_with_coverage` for 90 days lets it appear as an informational health item.

### Hosts and Hub

- **Observe and assess where the turn ran.** Work records, shapes, and transcript excerpts never leave the observing host. Assessment needs no owner lease, as in ADR-0467.
- **Exchange typed candidates.** Hub-coordinated hosts exchange candidates, reviews, resolutions, and usage aggregates on `/v1/sync/projects/{projectId}/knowledge-skill-candidates`. Records hold drafts, hashes, digests, and provenance, never work-record text. Candidates with the same practice and different names merge by the reviewer's catalog comparison.
- **Write on the convergence owner.** Only the [ADR-0466](../../../../coordination/sync/0466-coordinate-cross-host-knowledge-convergence-with-a-hub-owner-lease.md) owner materializes and commits.
- **Without a Hub,** a standalone host assesses, reviews, and writes locally under its own delegation.

### Budget

Skill learning has its own daily budget under the host provider budget, below rule capture in priority:

- at most 3 drafts and 3 reviews per repository per day, counting retries and retirement reviews;
- at most 120,000 tokens per day across repositories on a host.

Tokens added to a capture call by the work record count against the skill-learning budget, not the capture budget. Input and output tokens are reserved before each call. An unobserved usage keeps its reservation. The added capture input is bounded at 24 KiB per turn. Skill learning waits whenever rule capture or foreground work needs the provider.

Budget and admission waits preserve retry eligibility. They consume no failed-assignment attempt without a provider call. The resident records a resume time and selects other eligible work while a record waits. Practice workforce state requires the same schema 8 reader activation as practice events.

## Events, states, privacy, and failure meaning

The [practice learning contract](../../../../../specifications/knowledge/practice-learning.md) defines candidate states, the events `knowledge.skill_candidate.proposed`, `knowledge.skill_candidate.resolved`, `knowledge.skill.usage_assessed`, and `knowledge.skill.retired`, failure codes and their retry meaning, privacy and retention, and funnel measurement. Events carry identifiers, hashes, digests, and published skill paths only. Work-record text never leaves the observing host.

## Verification

Focused tests must show:

- an ordinary directive turn with an observed successful outcome yields a practice candidate without any owner teaching, and a one-off or failed turn does not;
- one capture call returns an unchanged rule capture and a separate practice, and a practice failure leaves rule capture intact;
- `already_covered` changes nothing, `partial_overlap` proposes a delta only for an unedited Lervo-generated skill, and a hand-written skill is never modified;
- the drafting agent cannot review its own draft, reviews bind the stated hashes, and rejection reasons close or reopen as specified;
- missing write roots wait with `publication_authority_missing`, and a `.claude/skills` entry is never overwritten;
- `unknown` coverage never retires, and `unused_with_coverage` triggers re-evaluation rather than deletion;
- two hosts observing the same practice produce one merged candidate, and a standalone host completes locally;
- reservations hold when usage is unobserved, and the funnel records each drop reason;
- a work record with no following owner turn is assessed after 30 minutes;
- the reviewer reads the retained, sanitized evidence bundle, and secret lines never reach a provider.
- nested JSON secrets are removed at storage and call boundaries, and read-scope revocation blocks later disclosure;
- budget waits resume without permanent failure or queue starvation, and pre-activation readers can still list assignments;
- accepted evidence survives a catalog change and reaches independent review again;
- asynchronous session completion updates the original verification command;
- load evidence reaches twenty unused covered turns and thirty-day re-evaluation without invocation.

Installed verification must show, on Mac and WSL, a skill learned from ordinary directive work without a teaching or request prompt, reviewed by a separate agent, published through a knowledge pull request, and later invoked.

## Implementation status

The standalone resident path is wired in source. The hooks keep their existing queue contract. Practice events use the schema 8 reader-activation gate. The [specification](../../../../../specifications/knowledge/practice-learning.md) records the implementation boundaries. Focused tests were written and not executed at the owner's request. Mac and WSL installed evidence is missing.

The Hub typed candidate and usage exchange is one [bounded follow-up](../../../../../roadmap/knowledge/background-practice-learning.md#bounded-exchange-follow-up). No cross-host completion or complete Hub usage coverage is claimed. The decisions above remain unchanged.
