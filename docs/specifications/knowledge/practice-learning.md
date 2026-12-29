# Practice learning contract

This specification holds the states, events, failure codes, privacy rules, and funnel measurement for [ADR-0543](../../decisions/knowledge/repository/canonicalization/patterns/0543-learn-portable-skills-from-practice-in-the-knowledge-resident.md), which learns portable skills from completed work in the knowledge resident.

## States and events

Candidate states:

- `observed`
- `assessed`
- `unresolved`: conflicting sources are retained for catalog re-evaluation.
- `drafted`
- `reviewed_accepted`, `reviewed_rejected`
- `materialized`
- `published`: set only before [ADR-0708](../../decisions/knowledge/store/0708-remove-pre-store-knowledge-code-and-keep-only-the-one-way-move.md) retired knowledge publication; a skill now goes from `materialized` to `exposed`.
- `exposed`
- `used`
- `retired`

Events:

- `knowledge.skill_candidate.proposed`: `candidateId`, `practiceDigest`, `workDigests`, `overlap` (`new | partial_overlap | conflict`), `targetSkill` or null, `draftHash`, `occurredAt`.
- `knowledge.skill_candidate.resolved`: `candidateId`, `decision`, `reasonCode`, `reviewerAgentId`, `reviewedDraftHash`, `catalogDigest`, `occurredAt`.
- `knowledge.skill.usage_assessed`: `skillName`, `versionHash`, `usageState`, `observedTurns`, `coverage`, `occurredAt`.
- `knowledge.skill.retired`: `skillName`, `versionHash`, `retirementCommit`, `occurredAt`. It is recorded only after the removal commit lands on the integration target. A pending retirement is a candidate state, not this event.

Materialization and publication reuse existing knowledge materialization and publication events, linked by commit and hash.

## Failure codes

| Code                                 | Meaning                                                                            | Retry                                         |
| ------------------------------------ | ---------------------------------------------------------------------------------- | --------------------------------------------- |
| `source_incomplete`                  | The work record was truncated or missing.                                          | Retryable with new evidence.                  |
| `verification_unavailable`           | No observed outcome.                                                               | Not promotable from this turn.                |
| `review_invalid`                     | The review did not bind the current hashes.                                        | Retried.                                      |
| `target_changed`                     | The skill file changed before writing.                                             | Re-assessed.                                  |
| `publication_authority_missing`      | The delegation lacks the root.                                                     | Waits for scope.                              |
| `usage_coverage_unknown`             | Coverage is incomplete.                                                            | Blocks retirement.                            |
| `provider_not_admitted`              | No admitted provider.                                                              | Waits.                                        |
| `assessment_expired`                 | Not resolved within 7 days.                                                        | Closed; the evidence bundle is deleted.       |
| `private_draft`                      | The private-text check of now refuses the stored draft of an open candidate.       | Closed; the draft is deleted.                 |
| `practice_budget_exhausted`          | The skill-learning reservation or attempt bound is exhausted.                      | Wait for the next budget window.              |
| `assessment_failed`                  | A practice operation failed without an assessment result.                          | Retry under the attempt and retention bounds. |
| `foreground_pending`                 | A foreground turn runs now; practice takes no share.                               | Wait for idle admission.                      |
| `practice_reader_activation_pending` | Configured readers have not activated schema 8.                                    | Wait before creating workforce state.         |
| `repository_not_on_base`             | The skill is a repository file and the checkout is off its base branch (ADR-0610). | Looked at again every 30 minutes.             |
| `repository_base_has_other_commits`  | As above, on a base branch with the owner's own commits (ADR-0704).                | Looked at again every 30 minutes.             |

## Privacy

- Work records live in `.lervo/state/knowledge/practice/`: Git-ignored, 0600 files in 0700 directories, A record without a practice is deleted at assessment. Evidence bundles stay on the observing host until their candidate is resolved, or for 7 days, as ADR-0543 "Evidence lasts until review" decides. Shapes keep only step kinds, executable identifiers, and digests. Tests cover the same permissions on macOS and Linux.
- Provider input is limited to repository paths inside the delegation's read roots, excludes paths the scanner classifies as private or secret, follows no symlink out of the repository, and is capped at 8 KiB per file and 32 KiB of evidence per candidate. The skill and rule catalog, and the draft under review, go beside the evidence under their own bounds ([ADR-1109](../../decisions/knowledge/repository/canonicalization/patterns/1109-bound-a-practice-call-by-its-evidence-and-reserve-its-tokens.md)).
- Executable identifiers are normalized to a name without directories.
- Events carry identifiers, hashes, digests, and published skill paths only.

## Funnel measurement

The resident records daily counts and drop reasons at each step: observed, assessed with practice, drafted, accepted, materialized, exposed, used. A month with no skill then shows where the funnel stopped.

## Source implementation

The terminal hooks retain their ADR-0542 contract. The resident shares one verified range read with native skill observation. Repository revisions and changed-file hashes come from the Stop change manifest. It never replaces these hashes with a later working-tree observation. Missing or truncated evidence cannot create a verified procedure. Codex skill-use coverage remains unknown.

The capture response adds nullable `practice` beside the unchanged `captureClass` contract. Invalid practice leaves the rule result intact. The legacy capture queue has no session field. The resident attaches preceding work only when the prompt digest, provider and capture time identify one prepared context. Ambiguous matches remain eligible for the 30-minute local assessment.

Evidence uses scanner exclusions, the delegation parent's read scope and shared credential classification. JSON secret keys are removed at every nesting level, without regard to case. They include `password`, `token`, `secret`, `api_key`, `authorization`, `cookie` and `private_key`. Text filtering also removes secret lines and host-specific home paths. Fragments with secret keys are dropped when their value boundary is unknown. Storage and provider-call boundaries apply both checks. A state write checks each record the stored file does not already hold byte for byte (`practice-store.ts`). A stored record passed the check when it was written, so a write costs what the turn added, not what the lists hold. When the stored file is absent or unreadable, every record is checked. A stricter check therefore reaches a stored record only when that record changes; work replies are filtered on every write. A draft is the one stored text that must not wait for that, because the write of a changed candidate would fail and lose what the cycle did. The start of every cycle therefore checks the draft of each open candidate, a write checks the drafts of the candidates it adds or changes, and either closes the candidate as `private_draft` when the check refuses its draft. An accepted draft is checked once more before the skill reaches the repository or the knowledge store. Closing by `assessment_expired` or `private_draft` deletes the draft, and so does writing the skill, which holds the text from then on. `practice-draft-refused.test.ts` and `practice-store-check.test.ts` in `packages/repository-knowledge-runtime/test` hold this.

A `private_draft` closing emits no `knowledge.skill_candidate.resolved` event. The funnel counts it as the drop `accepted:private_draft`.

The retained work record is the same scope projection supplied at assessment. Excluded paths, their hashes and reply lines are absent before its evidence hash is computed. Every assessment, draft and review revalidates current read authority before invocation. Revocation blocks disclosure of the retained bundle. It does not silently change a review's evidence hash. Changed-file excerpts require the observed content hash. Unchanged excerpts require a regular Git blob at the Stop commit. Each excerpt is at most 8 KiB. Evidence remains private on the observing host.

The private projection bounds work records at 128, retained evidence at 64, shapes at 2,048, assessment tombstones at 1,024 and daily funnel rows at 32. Shapes expire after 30 days. Evidence remains available through accepted review until materialization, rejection or seven-day expiry. A catalog change invalidates approval but preserves the work digests and evidence hashes for another draft and independent review. Generated-version metadata stays bounded at 1,024 entries. Capacity bounds grant no extra authority. `packages/repository-knowledge-runtime/src/practice-retention.ts` holds these bounds and closes candidates. `practice-store.ts` only reads and writes the state.

Drafting compares installed skills and applied rules by meaning. Repeated shapes inform ordering and review confidence. They never gate candidates. Provider catalog context contains skill and rule entries with their digest. The scanner inventory and read-root coordinates stay local. `already_covered` closes the observation. `partial_overlap` retains a delta proposal. A hand-written or edited skill stays unchanged. Only an exact generated-version hash permits an update. Conflicts wait as `unresolved`. An incomplete or ungrounded rejection permits one redraft after a new work digest arrives. Other rejections close the observation.

The generator and reviewer use separate workforce agent identities and leased sessions. Pinned read-only assignments retain the ordinary role, capability, ancestry and path-conflict checks. Reviews bind the draft, retained evidence, target preimage and complete catalog. Practice agents are named `Practice <role> <delegation prefix>`, and superseded delegations retire them like convergence workers. Accepted writes reuse the durable knowledge journal, verified workspace integration and the existing knowledge publication commit path. Their pinned write assignments bind private effect checkpoints to the assignment's task identity instead of a convergence obligation; those checkpoints are pruned once the assignment is no longer open. A missing `.agents/skills` normalization root creates one workstream scope decision for all waiting skills. It does not expand the delegation. Claude links are created only under a delegated root and only at an absent path.

Every new practice event, including `learning.observation.recorded`, requires event schema 8. The same activation barrier precedes practice workforce registration, assignment creation and leasing. Older readers must never encounter the new pinned read-only assignment form before activation. The existing activation planner checks every configured reader before enabling the writer. Event payload schemas reject work text and unknown fields. Deterministic expiry may resolve a candidate without a reviewer; `reviewerAgentId` and `reviewedDraftHash` are then nullable. `coverage` is `complete` or `unknown`.

The host skill-learning ledger reserves the estimated input tokens (ADR-1109) and the output before each call. It counts retries and retirement reviews toward the daily three-draft and three-review bounds. Missing usage retains the reservation. Added capture work is charged to the skill-learning ledger; the shared call still has one provider-reported usage receipt. Foreground work and pending rule capture take priority. Practice calls share resident call admission and the provider pause mechanism.

Admission and budget waits do not count as failed assignments or provider attempts. Preflight rejects private or oversized input locally first, so admission never masks it. It then selects the provider through ADR-0536 delegation-bounded admission, obtains call admission for that provider, and reserves the daily budget before workforce work starts. The adapter rechecks the admitted provider file before the call. An unattempted call releases its reservation. Work records, candidates and generated versions may keep a private `resumeAt` timestamp. Daily limits resume at the next UTC day; transient admission waits resume after one minute. The scheduler skips waiting records and selects eligible drafts or reviews. Actual failed assignments have a daily retry bound. A wait discovered after leasing preserves the lease for retry instead of completing it as failed. These fields carry no work text and add no event.

Native command evidence follows asynchronous execution sessions. A final `write_stdin` exit status updates the original `exec_command` step for that session. Running polls and unrelated sessions cannot prove verification.

Usage joins native observations by exact path and hash. Managed `skill.invoked` receipts require a matching `skill.resolved` hash in the same run and session. The projection keeps the two evidence levels distinct. A missing exposure observation, missing turn assessment, Codex coverage, another unobserved surface or unavailable host coverage keeps usage unknown. Re-evaluation requests review after 30 days and 20 covered turns. It grants no deletion authority. The reviewer keeps rare tasks and insufficient trigger-frequency evidence. Hand-written skills can produce health information only after 90 days of covered non-use.

Exposure comes from an exact-version `capability.loaded` skill receipt, or from exact file presence on the integration target followed by an observed terminal turn. The private `integrationObservedAt` timestamp records when that presence was first confirmed. Earlier turns cannot backdate exposure. Losing presence before exposure clears that timestamp. Selection and invocation events do not establish exposure. A loaded but uninvoked version can reach `unused_with_coverage` and re-evaluation.

The standalone source path is wired. Hub candidate and usage exchange remains the single [bounded exchange follow-up](../../roadmap/knowledge/background-practice-learning.md#bounded-exchange-follow-up). Hub-coordinated hosts still assess and review locally. Only the convergence owner writes. Hub usage cannot become complete before typed host aggregates are implemented. Mac and WSL installed acceptance remains pending. Focused tests were written and were not run.
