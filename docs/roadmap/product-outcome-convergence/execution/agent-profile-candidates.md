# Agent-profile candidates

State: `historical`

Superseded by: [ADR-0533](../../../decisions/knowledge/repository/canonicalization/patterns/0533-remove-the-development-pattern-pipeline.md). The implementation below is historical. No background learning takes its place (ADR-1144).

Outcome: eligible runtime evidence becomes a reviewable agent-profile candidate.

- `role candidate` provides exact evidence-bound proposal, review, activation, status, supersession, and rollback routes.
- Every candidate binds at least two independent managed `role.profile.activated` and passed-verification pairs for one exact source role contract.
- Activation rechecks current evidence and user-owned target bytes, resolves the installed role, and retains exact predecessor bytes for rollback.
- The existing improvement-effect lifecycle registers a reviewed baseline and observes post-activation treatment with attribution `unestablished`.

Preserve user ownership, exact version and hash binding, provider-neutral evidence, explicit review and rollback authority, and separation between runtime activation evidence and effect claims.

Focused tests cover create/delete rollback, versioned replacement/restore rollback, changed-evidence rejection, and effect observation. The packed external-consumer journey activates, resolves, and rolls back the reviewed profile.
