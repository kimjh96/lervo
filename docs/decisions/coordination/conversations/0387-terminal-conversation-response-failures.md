# ADR-0387: Terminal outcomes for conversation response failures

- Status: `superseded`
- Decision date: 2026-09-08

Superseded by [ADR-0673](../../execution/applications/0673-make-the-ade-the-reference-surface-and-remove-discord.md). Lervo no longer ships this capability.

## Context

A Discord question reached intent resolution and produced a valid Codex response artifact, but publication writing repeatedly failed. The interaction runtime reduced the responder error to `response_generation_failed`, retried without an attempt bound, and showed no terminal outcome. Later messages completed while the original request remained silently active.

Another silence path occurred before response execution: an unaddressed human message in a dedicated mapped channel asked the same managed turn to decide semantic participation. When that provider call failed, the runtime recorded `relevance_unavailable` as an observed decision without entering bounded response failure handling.

## Decision

### Failure classification and evaluation

The responder boundary preserves provider-neutral classifications. The installed Node distinguishes these failures by durable code:

| Failure | Durable code |
| --- | --- |
| Unknown generation | `response_generation_failed` |
| Unconfirmed effects | `response_effect_unconfirmed` |
| Repository context | `response_context_unavailable` |
| Provider | `response_provider_unavailable` |
| Provider capacity | `response_provider_capacity` |
| Evidence storage | `response_storage_unavailable` |
| Writing evaluation | `response_evaluation_unavailable` |
| Writing policy | `response_writing_blocked` |
| Execution contract | `response_execution_invalid` |
| Response contract | `response_contract_invalid` |
| Publication verification | `publication_verification_failed` |

Provider-specific error prose and payloads do not cross this boundary.

An unavailable or invalid semantic evaluator differs from a completed evaluation rejecting content:

- Evaluator unavailability retains the generated artifact for bounded retry: a Claude evaluation failure does not rerun the Codex response.
- A completed rejection removes the candidate and permits one bounded regeneration attempt.

### Bounded retries and terminal responses

Each deployment sets `policy.maxResponseAttempts` to 1–10, defaulting to 3. Only failures with a proven transient disposition are rescheduled while the current claim attempt is below the bound. Examples include response-artifact storage failure, writing-evaluator unavailability, provider startup or read-only turn failure, and provider-reported capacity exhaustion. Capacity retries use bounded exponential delay with source-event-derived jitter; other retries use the configured delay.

Repository-context, provider protocol/stream, contract, telemetry, and unknown failures remain terminal to avoid repeating ambiguous work. This read-only conversation policy never replays native repository-work effects.

A non-retryable failure or exhausted retry budget:

1. Creates one fixed multilingual status artifact.
2. Verifies it through a deterministic no-model writing contract.
3. Records a normal durable outbox message.
4. Completes the inbox as `failed_terminal`.

The static response names only the safe failure category and attempt count. It excludes source event, run, workstream, and revision IDs; prompt text; provider errors; credentials; model output; and unrestricted artifact locations.

Supervision admission is an exception because exact source binding and standing-successor preparation are idempotent and restart-recoverable. An unclassified admission error maps to retryable `response_effect_unconfirmed`. The same source may re-enter admission within the existing attempt bound without rerunning managed classification or creating another successor. Repository work never receives this retry permission.

An interrupted repository-work turn first reconciles an exact verified canonical completion into its local projection without rerunning the provider. A missing or conflicting completion remains nonretryable `response_effect_unconfirmed`, not generic response generation failure. If reconciliation exhausts or a post-effect repository completion gate remains unresolved, the fixed response states that the effect state is unconfirmed and directs the requester not to repeat the operation before inspection.

Retry selection uses availability time and bounded batches. Rescheduling places failed items behind ready newer work; exhaustion prevents a permanently poisoned item from consuming future cycles.

### Human participation and response ownership

`policy.unaddressedHumanMessages` independently controls whether unaddressed human messages require semantic participation evaluation:

- `evaluate` preserves selective shared-channel behavior.
- `respond` assigns every eligible unaddressed human message to the deterministic turn owner with reason `owned_human_message`, without claiming semantic relevance.

Discord natural-language routing defaults to `respond`; deployments without routing default to `evaluate`. Mention-only, silent, actor, automation-depth, cooldown, hourly-rate, and turn-ownership checks take precedence.

The owned responder performs the managed turn. Provider and structured-output failures enter the same classified, bounded retry and visible terminal-failure path as other response failures. Unaddressed agent messages still require semantic relevance to prevent the human guarantee from creating agent reply loops.

### Durable completion

The durable inbox retains terminal failure code, failure time, and attempt count alongside its completed state. `failed_terminal` means generation or publication did not complete and a verified explanatory message was queued; it does not prove platform delivery. The ordinary outbox delivery receipt separately proves delivery. Failure to store or verify the fixed terminal response is an interaction runtime failure, not another unbounded generation retry.

## State and failure meaning

| State or code | Required fields | Meaning |
| --- | --- | --- |
| `retry_scheduled` | source event, role, failure code, attempt, next attempt time | Another bounded attempt may run; no reply has been queued. |
| `failed_terminal` | source event, role, failure code, attempt count, fixed verified outbound | Generation or publication ended and an explanatory reply was queued. |
| `response_effect_unconfirmed` | source event, role, attempt, failure time | Idempotent supervision admission is being reconciled, or repository work lacks one exact matching verified canonical completion. The code contains no effect payload and proves neither success nor absence. |
| `owned_human_message` | source event, policy, role, deterministic owner, `relevance=not_checked`, decision time | An eligible unaddressed human message must enter response handling without a semantic relevance claim. |
| `response_context_unavailable` | source event, role, attempt, failure time | Repository snapshot, knowledge, selected context, or context injection could not be completed. |
| `response_provider_unavailable` | source event, role, attempt, failure time | The provider process, protocol, stream, turn, or result could not be completed. |
| `response_provider_capacity` | source event, role, attempt, failure time; next attempt time when rescheduled | The provider explicitly reported temporary model capacity exhaustion; no model output is claimed. |
| `response_storage_unavailable` | source event, role, attempt, failure time | Required response artifact or telemetry evidence could not be committed. |
| `response_writing_blocked` | source event, role, attempt, failure time | Generated content failed its writing contract. |
| `response_evaluation_unavailable` | source event, role, attempt, failure time | The independent writing evaluator failed or returned an invalid contract; the generated artifact remains cached for retry. |
| `response_execution_invalid` | source event, role, attempt, failure time | Managed execution evidence or independent session binding was invalid. |
| `response_contract_invalid` | source event, role, attempt, failure time | The request, message artifact, authority, or response contract was invalid. |
| `publication_verification_failed` | source event, role, attempt, failure time | A candidate's permit or publication evidence could not be verified. |

No new global event is added. The existing `provider.turn.failed` event may carry either failure code below. Both use required fields `providerTurnId`, `failureCode`, and `diagnosticDigest`, which follow existing private adapter-event retention; only the digest, never the provider message or prompt, is recorded.

- `failureCode=provider_capacity_unavailable`: a provider's machine-readable overload code or structured upstream HTTP 503 reports temporary capacity loss. HTTP 429 and untyped failure prose do not imply this code. It means the turn failed for explicitly reported temporary capacity, not that the model was invalid or repository work is safe to replay.
- `failureCode=provider_usage_limited`: a machine-readable provider error reports exhausted account usage allowance (Codex `usageLimitExceeded` / `usage_limit_exceeded`). Provider reset prose is neither parsed nor recorded. The account cannot serve another turn until the provider restores its allowance, so conversation responses classify this as `response_provider_unavailable` without retry. It does not prove that the model, request, or repository was invalid.

The interaction SQLite inbox and outbox own response state. Any future global telemetry event must separately define retention and allowlisted fields.

The new policy value and decision reason contain no message text, provider payload, credential, or model output. They inherit the existing bounded participation-decision retention and privacy contract.

## Consequences

Every accepted responding interaction queues its intended reply, remains within an explicit retry budget, or queues a visible terminal explanation. A successful generation artifact alone is not a reply; a terminal failure reply alone does not prove delivery.

## References

- [Natural-language Discord conversation routing](0384-explicit-discord-read-and-continuation-modes.md)
- Conversation deployment composition architecture, removed by [ADR-0673](../../execution/applications/0673-make-the-ade-the-reference-surface-and-remove-discord.md)
