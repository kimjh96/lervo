# Installed supervision request intake

An active installed owner can bind one request to its current workstream through local stdin, which uses the Node intake under the exclusive owner lease. Admission identifies the current installed goal; it does not imply creation of an unrelated goal.

## Startup and request triggers

Installation alone is not a request trigger. A configured owner without an exact `work.supervision.bound` origin remains dormant and performs no reasoning or effect.

When a process starts with an older origin already bound, its first observation records only a source cursor. Startup, a mandate revision, and removal of a cumulative budget block are not fresh instructions. An unresolved recorded decision is still reconciled before this deferral.

A leased or dispatched assignment without a terminal event is an unfinished durable duty. After restart, it resumes through ordinary admission, readiness, and recovery checks. This is neither a new request nor permission to repeat a confirmed effect.

A later canonical source change wakes the ordinary owner loop for otherwise deferred work. A request newly bound after process start runs without an extra synthetic trigger.

The origin check precedes the owner lease, peer refresh, pending result delivery, recovery, reasoning, and effect preparation.

## Intake contracts and decisions

- [Binding, evidence and refusal contract](request-intake/binding.md)
- [Standing lineage and successor intake](request-intake/standing-lineage.md)

[ADR-0672](../../../../../../decisions/execution/applications/0672-make-the-ade-the-reference-surface-and-remove-discord.md) removed the Discord intake that followed [ADR-0410](../../../../../../decisions/execution/orchestration/governed-work/0410-intent-routed-supervision-goal-intake.md). A stored request whose source is `discord` stays readable, but it carries no verified requester provenance, and supervision never treats it as a human request.

Standing lineage selected by `outcomeSupervision.standing` follows [ADR-0405](../../../../../../decisions/execution/orchestration/governed-work/0405-standing-supervision-lineage.md).

The restart exception for unfinished durable worker duty follows [ADR-0429](../../../../../../decisions/execution/orchestration/governed-work/request-intake/0429-resume-durable-worker-duty-after-owner-restart.md).
