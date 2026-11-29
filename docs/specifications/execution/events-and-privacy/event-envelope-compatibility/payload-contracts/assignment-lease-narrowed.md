# `assignment.lease.narrowed`

In Lervo ADE coordination, a conversation's lease grows path by path as its agent writes, and at each turn's end it narrows to the entries the generation still changes. Schema 18 adds this event, which records one narrowing. Schemas 1 through 17 reject the type.

The coordination specification is [Lervo ADE coordination](../../../product-surfaces/ade-coordination.md) ("How the lease narrows").

## Fields

All nine fields are required, and no other key is kept: the payload screen drops any other field before validation.

- `assignmentId`: the conversation's assignment, `asn_` and 24 hex digits.
- `agentId`: the agent that holds the lease, `agt_` and 24 hex digits.
- `leaseGeneration`: the lease's generation, an integer of at least 1, as `generation` in `assignment.claimed`. A narrowing never changes it.
- `revision`: the assignment's revision after the narrowing, an integer of at least 2, since a narrowing always follows the revision it read.
- `expectedPathDigest`: the digest `assignment.claimed` uses, `sha256:` and 64 hex digits over the lease's sorted path set after the narrowing.
- `expectedPathCount`: how many entries the lease holds after the narrowing, 0 to 9,999. A turn whose changes all integrated narrows the lease to none.
- `removedPathCount`: how many entries this narrowing released, 1 to 10,000.
- `cause`: `reconcile`, the only cause: a reconciliation at the turn's end or at the lead session's exit.
- `occurredAt`: when the lease narrowed.

## Envelope

The workforce transition that narrows the lease records the event in the repository's store, as it records `assignment.lease.widened`, with `schemaVersion: 18`. A failed event restores the assignment's bytes, so a narrowing at schema 18 never commits without it ([ADR-0205](../../../../../decisions/execution/orchestration/0205-conflict-safe-repository-agent-workforce.md)).

It carries no path, tool input, command text, or file content: the released entries appear only as a count, and the kept ones as the digest and count of the set. Readers ship first. The automatic writer target stays at 16 until a later release raises it under the reader rule.

## Failure meaning

- Below schema 18 the writer records nothing for a narrowing, and the narrowing commits anyway, because a lease that keeps paths it no longer changes refuses other conversations for as long as its session works. A missing event below 18 therefore never means that the lease did not narrow; the next `assignment.lease.widened` carries the narrowed set's digest and count.
- At schema 18 or later a failed event leaves the lease as it was, and the next reconciliation narrows again.
- The event proves that the lease released entries, not that another agent claimed them or that the released paths were never written.
- A `cause` other than `reconcile` is refused rather than kept as an open string, so a new cause needs a new reader first.
- A payload outside this closed shape is refused, and the envelope refuses the type below schema 18.
