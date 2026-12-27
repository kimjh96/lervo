# Advertised command families

The usage string in `knowledge-usage.ts` advertises the following interface. Enforcement belongs to the respective handlers.

- Refresh: optional root, rebuild, integration-head, apply plan ID, and JSON output.
- Canonicalization: status with an optional candidate ID; defer or reject review with reviewer and candidate-hash approval; promotion with canonical target, target hash, reviewer, and candidate-hash approval.
- Patterns: provider-backed proposal from JSON or stdin; status; accept, reject, defer, or supersede review; approved promotion; effect collection, registration, and observation. Effect collection requires local events in the advertised syntax. Registration and observation advertise optional local events and paired apply/write options.
- Normalization: provider or candidate selection, optional model/executable/timeout, and apply by plan ID with an optional cross-check provider. Lervo cross-checks the plan independently before it applies it ([ADR-0561](../../decisions/foundation/0561-decide-without-the-owner-cross-check-reversible-effect-notice.md)).
- Workers and convergence: once or watch with a provider; status or inspect; delegation from reviewed JSON with an optional asset manifest and apply plan; explicit provider probe.
- Materialization recovery: `materialize --recover` with optional root and JSON output. [ADR-0529](../../decisions/knowledge/semantics/0529-remove-the-semantic-compilation-pipeline.md) removed semantic compilation and review.
- Structure: delete, move, merge, and heading-based split of relative Markdown paths, with an optional exact plan ID and cross-check provider for apply.
- Revert: `revert <effect-commit>` undoes one cross-checked layout, migration, bridge, bootstrap, normalization, or structure commit.
- Freshness: status, review, apply with an after-hash approval and optional reviewer, revert, reject with `not_stale` or `incorrect`, and acknowledge.
- Decisions: `decisions` lists the undeclared differences found between decision records, the records not compared yet, and the kept pairs; `decisions keep` keeps one pair with a reason ([ADR-0930](../../decisions/knowledge/documents/links/0930-compare-each-new-decision-record-with-the-older-ones.md)).
- Instructions: provider-backed intake from JSON or stdin, status, apply/reject review with reviewer and candidate-hash approval, and a Claude bridge with an optional plan ID and cross-check provider for apply.
- Rules and skills: owner rules listed, or one shown, audited, its usage read, or restored by scope or from a backup plan; the violations the turn judge confirmed, by agent and since a time; the told breaks of committed text that still stand without an answer, listed, or one answered by its ID ([ADR-1041](../../decisions/knowledge/store/turn-judgment/1041-tell-every-open-break-of-committed-text-in-one-denied-call.md), [ADR-1020](../../decisions/knowledge/store/turn-judgment/1020-review-what-an-agent-answers-for-a-break-of-committed-text.md)); each rule's enforcement profile, listed or set with points, gaps, or a reason and evidence ([ADR-0743](../../decisions/knowledge/store/0743-give-every-owner-rule-an-enforcement-point.md)); a day's rule report; and learned skills, listed or one shown.
- Lesson comparison: `lesson-comparison start --days <1-14>`, `stop`, and `report` run the trial that holds an agent's step once to be read against its lessons ([ADR-0928](../../decisions/knowledge/store/agent-memory/0928-try-holding-a-step-once-to-read-it-against-the-agents-lessons.md)).
- Duties: `duties start --days <1-14>`, `stop`, and `report` run the trial that asks an agent to record each duty of a rule or lesson before its next step, and `duties <rule-id | memory-id>` keeps what the agent writes on standard input ([ADR-0974](../../decisions/knowledge/store/agent-memory/0974-try-having-an-agent-record-a-texts-duties-before-its-next-step.md)).
- Lint and query: read-only lint and recommended query with optional record, verification, path, artifact, action, and continuation inputs.

[ADR-0560](../../decisions/foundation/0560-remove-unused-subsystems-to-harden-the-core.md) removed OKF export and import, `impact`, `refresh-candidate`, and the `find-replay` route.

Most families advertise root and JSON options; worker and convergence syntax has narrower option lists. Help text alone proves neither mutation authority nor exact parser validation, imported handler behavior, or successful execution.
