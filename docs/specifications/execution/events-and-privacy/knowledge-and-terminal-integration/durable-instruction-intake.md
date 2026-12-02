# Durable-instruction intake

Under [ADR-0561](../../../../decisions/foundation/0561-decide-without-the-owner-cross-check-reversible-effect-notice.md), an owner rule is always stored and applied. Nothing waits for an owner review, approval, or hash.

## Intake

An agent submits most rules, so its request is never taken as the owner's words. The request file carries `ownerWords`: one to eight sentences quoted word for word from messages the owner sent in the app in this project in the last seven days. Intake finds each quote in the [owner's kept turns](../../../knowledge/instruction-capture/runtime.md#queue-and-state). A quote is whole sentences in a row or a whole turn, whatever its white space and end punctuation; a piece of a sentence is refused, because it can say the opposite. Without quotes it returns `not_stored` with `owner_words_missing`; which asks the agent to add them. With a quote no kept turn holds it returns `held` with `owner_words_not_found`. Nothing is stored or queued then. Only a person at an interactive terminal records a request without a quote, after confirming it as their own rule.

`knowledge instruction intake` transiently sends only the supplied request and the bounded instruction catalog to the selected no-capability provider grounding adapter, with a 120-second bound. The grounded rule's risk, operation, conflict, confidence, authority, and scope are classification, not admission:

- Broad, removal, policy, and authority-changing rules are stored with that classification in the rule's frontmatter (`authority`, `operation`, `risk`, `classification`).
- Unspecified scope means repository-wide.
- A rule that lists older catalog entries in `replaces` deletes each one that is a Lervo-generated rule under `docs/instructions/generated/` with the same scope, and only when the rule's operation is `replace` and its title, statement, or exceptions name that rule's ID. User-owned instruction files are never deleted; a skipped replacement is reported as `replacement_not_generated_rule`, `replacement_absent`, or `replacement_scope_differs`. The new rule's frontmatter lists the rule IDs it replaced.
- The classifier's list alone deletes nothing. On 2026-11-30 a rule about how many work streams run at once listed three unrelated owner rules as replaced, and they were deleted without anyone noticing (issue #830). A listed rule that the new rule does not declare it replaces (`replacement_not_declared`) or does not name (`replacement_not_named`) stays. Intake returns it in `heldReplacementPaths` and prints it as `kept, not named as replaced`. The apply commit names it in a `Lervo-Held-Replacement: <rule-id>` trailer, so a rule captured from conversation reports it too: the [learned notice](../../../../decisions/execution/applications/0549-tell-the-owner-what-lervo-learned-after-development.md) shows `(kept <rule-id>, not named as replaced; ...)`. A person retires such a rule on purpose with `lervo knowledge instruction retire <rule-id>`. A retried candidate restores a rule that an earlier apply deleted without naming it and without committing the deletion.
- Because owners rarely write rule IDs, a rule captured from conversation now almost never replaces another by itself. Two contradicting rules are then both delivered until one is retired. In a repository at the generated-rule bound, a correcting rule adds a file, so the layout refuses it with `document_directory_file_capacity_exceeded` and it waits ([ADR-0684](../../../../decisions/knowledge/documents/capture/0684-bound-the-owner-rule-folder-by-what-context-delivers.md)). The independent cross-check does not judge `replaces`, and a rule kept in the owner's own wording skips the cross-check, so nothing yet supplies evidence for an unnamed replacement. The rule lifecycle of the knowledge store (ADR-0687) restores automatic replacement through a conflict check with evidence that the owner confirms.
- `none` and `workstream` dispositions are not repository-long rules and store nothing.

## Fidelity check

The only check for an explicit owner rule is that the rule matches what the owner said. Every rule is checked, also one whose statement is the owner's own words: its title and exceptions are not, and the words can be a question. A fresh no-capability provider session, independent of the grounding call, compares it with the owner's words and the end of the agent reply the newest one answered (`durable_instruction_cross_check`). A turn of at most 2 KiB is sent whole. Of a longer one, the check gets the first paragraph, the paragraph that leads into the quotes with the list they are in, and everything after them, where a later sentence can take them back. It answers `unclear` when the text left out could change the meaning, and is then asked once more with the whole turn. A rule that replaces others is checked with the text of each, and agreed to only when the owner's words also end or change what they say. A sentence that only names the rule it replaces is bookkeeping and no reason to disagree. Only `agree` stores it (`fidelity: cross_checked`).

## Held rules

A rule the owner's words do not confirm is never dropped without a word. When the fidelity check disagrees, or a quote is in no kept turn, intake returns `held` and exits non-zero. The rule is not in force. It stays as an `owner_words_unmatched` item, with its title, its text, and the reasons, in a private file of its own under `.lervo/state/knowledge/instruction-capture/held-rules/`. Attention shows it as Lervo debt (`captured_decision`), and `lervo knowledge instruction capture` prints it. An agent's prompt names how many items are held, never an unconfirmed rule's title or text. Once a rule with the same title and text is stored, the item is cleared; `capture --dismiss <capture-id>` clears it too. A held rule stays 30 days. At least seven days before it is removed, attention, the capture command, and the count in an agent's prompt say so, also on a host that ran nothing for a month. Submitting it again starts the time over. At 64 held rules, intake returns `not_stored` with `held_rules_full`, a rule the background could not confirm waits in the queue and is shown as held, attention says there is no room, and none is dropped. A waiting rule is settled: no model is asked about it again, and it takes the first room a dismissal or removal leaves. An owner's short approval of an agent's proposal, such as "go ahead", is held this way when the check cannot confirm the rule from it.

## Who said it

Each stored rule keeps, on this Mac only, who said each of its sentences. Intake and owner-turn capture label every sentence of the statement and exceptions when they store the candidate:

- `owner_words`: the sentence is in a message the owner sent.
- `owner_saw_proposal`: it is in the agent reply the owner answered in the app, where the owner sees it before answering.
- `checked_wording`: neither; an agent worded it, and the independent check agreed that the owner's words say it.

The record names each message the rule came from: the app's number and when the owner said it. A rule a person confirmed at a terminal has no number. The record also keeps the owner's words behind the rule, the quotes, or the whole message when none were quoted. It is a private 0600 file, `rule-sources/<rule-id>.json` under `.lervo/state/knowledge/instruction-capture/`. It is Git-ignored, and rule files, events, and exports never carry it. `lervo knowledge rules show <rule-id>` prints it after the rule under "Who said it (kept on this Mac only)", and `--json` adds it as `source`. A rule without the file shows "Not confirmed": it stays in force, because Lervo takes back only a rule shown not to be the owner's.

## Background retry

When grounding fails, the rule text is missing, or the fidelity check cannot run, the owner's quoted turns are written to the private owner-turn capture queue as a **retained** record, never the agent's request. A retained record never expires and is never evicted. The knowledge resident assesses it with the [owner-turn capture](../../../knowledge/instruction-capture.md) path, including that path's independent cross-check. After a failed attempt, it waits an exponentially growing delay of at most one day. Intake then returns `queued`. If 32 retained records already wait, intake returns `not_stored` with `retained_queue_full` and exit status 1.

Grounding failure reasons remain `semantic_resolution_failed` plus one stage reason: `semantic_resolution_provider_timed_out`, `semantic_resolution_provider_unavailable`, `semantic_resolution_provider_process_failed`, `semantic_resolution_proposal_invalid`, or `semantic_resolution_resolver_failed`. No reason carries provider output.

## Storage and application

A checked rule is stored as a local candidate containing the normalized typed instruction, exact proposed Markdown and hash, source snapshot and instruction-catalog digest, plan coordinates, and request and resolver digests. The candidate never contains the raw request.

On a single host or the convergence owner, intake applies the candidate immediately; otherwise the candidate waits for the Hub exchange and the owner's resident. Each resident cycle on the owner applies every stored candidate. Apply rebuilds the plan against current bytes. If the same rule is already present, the candidate settles as `current`. Apply writes the generated rule, deletes the generated rules it replaces in the same transaction, and records `knowledge.materialization.applied` with `operation=durable_instruction_intake`. The payload carries plan and source coordinates, policy and compiler coordinates, a hash-only apply digest bound to the settling identity `lervo`, complete coverage, the created, updated, unchanged, and deleted counts, before and after catalog digests, and the application time. It excludes requests, rule text, Markdown bodies, absolute paths, provider output, configuration, and credentials.

On a Hub-coordinated owner, the rule file and each replaced rule's deletion are committed together as `Lervo Knowledge` with the subject `docs: apply an owner rule`. The commit names each replaced rule in a `Lervo-Replaced-Rule: <rule-id>` trailer, beside `Lervo-Instruction-Candidate`. The candidate settles only after that commit exists. If the commit fails, the written rule and its apply event stay, and the next cycle retries the commit.

Intake results are `applied`, `current`, `stored`, `held`, `queued`, `ignored`, `workstream`, or `not_stored`; no path returns `pending`, and no reason is `automatic_gate_not_satisfied`.

## Notice and undo

The [ADR-0549 learned notice](../../../../decisions/execution/applications/0549-tell-the-owner-what-lervo-learned-after-development.md) reports each stored rule after the fact, as `stored owner rule "<title>" (<path>) (replaced <rule-id>)`, with the undo command. The notice is information, not a task.

`lervo knowledge instruction retire <rule-id>` deletes one generated rule and commits the deletion as `Lervo Knowledge` with the subject `docs: retire an owner rule`, on a single host as on a Hub-coordinated owner. It never leaves a rule deleted in a working tree without a commit (issue #834): it refuses before deleting on a host that does not own convergence and on a checkout off its base branch, and puts the rule back if the commit does not land. Outside Git it only removes the file. Reverting the owner-rule commit restores a replaced rule. `lervo knowledge instruction review`, its `--reviewer`, and its `--approval` are removed.

### A rule the full folder holds

Issue #834: when the generated-rule folder holds its limit ([ADR-0684](../../../../decisions/knowledge/documents/capture/0684-bound-the-owner-rule-folder-by-what-context-delivers.md)), a stored rule is held, not in force. Nothing is deleted to make room, and the hold never looks like success:

- Intake prints `Held, not in force` with the folder's count, its limit, and the commands that make room, only for a rule that adds a file: its target does not exist and it neither replaces nor removes a rule. `--json` adds `heldAtLimit` with `limit` and `ruleCount`.
- A hold begins at the first refusal whose code says the folder is full, whatever failed before. It records a learned-notice line, effect `owner_rule_hold_at_folder_limit`, with the count, the limit, and the withdraw command, timed at the cycle that observed the hold, so a notice shown earlier never hides it. Cycles that only continue the hold add nothing, and a write that failed is retried at the next attempt. The journal keeps the newest 64 notices, so a hold that outlasts its line is reported again. A rule held again after it once applied starts a new hold.
- Attention says `Held, not in force` for that candidate, and the compact prompt line counts the held candidates.
- These surfaces are the host's own. On a Hub-coordinated project, they appear on the convergence owner, which applies candidates.

`lervo knowledge instruction withdraw <candidate-id>` takes a stored candidate out of the apply queue before it is applied, such as one a later candidate replaces or one that repeats a written rule. It keeps the candidate's exact bytes under `.lervo/state/knowledge/withdrawn-instruction-candidates/`. `--restore` puts it back with its original time; only the newest 64 withdrawals are kept, so an older one cannot be restored. Each withdrawal and restore records a learned-notice line with its undo. Withdrawal and apply hold the same lock per candidate.

Withdrawal and restore work on a single-host project only. On a Hub-coordinated project, every host keeps its own copy of a candidate until the exchange resolves it, so a withdrawal on one host would not reach the host that applies it. Such a project refuses both, says why, and changes nothing. Cross-host withdrawal is plan item `pli_5aa35704a6ccf2d8e30fa359`. Withdrawal also refuses two other cases and changes nothing:

- **Already applied.** An apply of this candidate was recorded, which happens before its commit settles, so the candidate cannot be withdrawn even while the commit is pending. The refusal names `lervo knowledge instruction retire <rule-id>`.
- **Already in force.** The target file already holds the text the candidate proposes, but no apply of it was recorded, so an earlier rule says the same. Retiring would delete the rule in force, so the refusal says the candidate settles on its own at the next apply instead.

## Owner-turn capture

The direct `UserPromptSubmit` hook performs no semantic grounding and reports `unmanaged_terminal_retrieval_only`. It only queues the owner's turn for [owner-turn instruction capture](../../../knowledge/instruction-capture.md). The knowledge resident assesses it off the critical path and stores a candidate of this same kind, with `captureSource` and `captureId`, only after an independent cross-check agrees.
