# `terminal.turn.cached_base_observed`

[ADR-0669](../../../../../decisions/execution/providers/hooks/0669-keep-turn-evidence-for-cached-base-and-stop-less-turns.md) gives a turn that the launcher answered from the cached base ([ADR-0645](../../../../../decisions/execution/providers/hooks/0645-answer-an-unserved-prompt-from-the-cached-base.md)) its own record. The turn's Stop writes it. Schema 17 adds this event. Schemas 1 through 16 reject the type.

## Fields

All fields are required. No other key is kept: the payload screen drops any other field before validation.

- `observationId`: `tobs_` and 32 hex digits, derived from the event ID.
- `providerSessionDigest`: the SHA-256 digest of the provider and session ID, as on the session's other turn records.
- `contextStatus`: always `cached_base_delivered`. The launcher printed the cached base, and that is the only claim this record makes. It records no selection or loading.
- `baseDeliveryReason`: why the context server did not take the prompt: `no_server`, `unreachable`, or `declined_busy`, as on `terminal.context.base_delivered`.
- `baseContentDigest`: the SHA-256 of the exact bytes the launcher printed.
- `basePreparedAt`: when the server prepared that base: the delivery time minus the base's age.
- `baseDeliveredAt`: when the launcher printed it: the time of the session's turn file.
- `providerInjectionStatus`: always `unobserved`. `providerUseStatus`: always `unknown`. These are the same as on `terminal.context.prepared`, so no reader can count the base as used.
- `ending`: always `stop_hook`.
- `repositoryObservation`: always `unobserved`, with `repositoryUnobservedReason: no_prepared_snapshot`. The turn took no prompt-time snapshot, so its change is unknown. It must not be read as unchanged.

## Envelope

The envelope uses the session's unmanaged run and session, `run_unmanaged_<digest>` and `ses_unmanaged_<digest>`, with `actor.kind: provider`. So the record joins the session's other turn records. The event ID is `evt_` and the first 32 hex digits of the SHA-256 of the session digest, the delivery time in milliseconds, and the base digest. A retried Stop, or a served Stop followed by an in-process one, therefore records once.

## Where the facts come from

Launcher version 9 writes the session's turn file, `<store>/base/<session>.turn`, owner-only. It holds `{"reason", "age", "digest"}`: the fallback reason, the base's age in milliseconds, and the digest of the printed bytes. The prompt text and the base text never enter the file. A Stop reads at most 256 bytes of the file. It accepts a reason only from the closed set, an age from 0 to 30 minutes, and a `sha256:` digest of 64 hex digits.

## Failure meaning

- The writer records the event only at writer schema 17 or later.
- A Stop records the event only when the session's turn file is newer than the session's latest prepared context, or when the session has no prepared context.
- An older launcher's empty file, or a malformed one, yields no record of the cached-base turn. The interrupted turn it ended is still settled, because the file's time dates the prompt.
- A cached-base turn that never reaches its Stop has no record. `terminal.context.base_delivered` still counts it. The turn file keeps only the session's latest delivery, so a later cached-base prompt replaces an earlier one whose Stop never ran.
- A Stop that fails to write it loses only this record. The Stop's answer does not change.
