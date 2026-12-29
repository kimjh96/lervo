# ADR-0943: Depend on a referenced directory existing, not on its content

Status: `accepted`
Decision date: 2026-12-24
Amended by: [ADR-1070](1070-give-every-suspect-document-its-turn-and-bind-a-judgment-only-to-what-it-read.md) (a draft no longer falls with the bytes of a file the document only links)
Amends: [ADR-0494](../../maintenance/0494-recover-missing-document-evidence-before-requesting-owner-input.md) (what a dependency witness binds)
Related: [ADR-0463](../0463-refresh-stale-documents-with-evidence-bound-minimal-edits.md), [ADR-0606](../../maintenance/0606-close-the-adr-0598-and-0599-follow-ups.md)

## Context

A freshness draft and a no-change assessment hold only while their dependency witness is current. The witness bound the Git object of every path the document refers to. For a directory that object is a tree, which changes whenever any file is added, edited, or removed below it.

A document that links a busy directory therefore lost every judgment within hours. On this repository, between 2026-12-23T13:12Z and 2026-12-24T14:32Z under CLI 0.105.10:

- `docs/architecture/system.md` was judged 10 times at about 7,500 tokens each, and all 10 results were superseded as `source_changed` between 11 minutes and 4.5 hours later.
- In all 9 gaps between them the object of `docs/decisions` had changed. A referenced file had also changed in 2 of the 9.
- The document's bytes, the finding, the policy, the contract, and the references were the same all 10 times.
- It is a `safety` finding, so it came first each time, and the findings behind it grew from 66 to 97.

Of 34 stored witnesses in this repository 30 name at least one path without a file extension, which is how a directory looks there.

## Decision

1. A reference to a directory says that the directory exists. When the document only refers to it, the witness lists it in `directories`, and the witness holds while the path is still a directory at the compared revision. A file in its place does not hold. Before a draft is applied, the path must be a directory in the working tree too.
2. A path the judgment read stays bound to its exact object, a directory too: each connected path change, its new name after a rename, and each evidence file.
3. A referenced file stays bound to its bytes, because the document can state what the file says.
4. `directories` is left out when it is empty, so other witnesses keep their digest. The bound of 256 paths covers objects and directories together.
5. `document-freshness-assessment.ts` owns the comparison at a revision, and the lifecycle and staleness readers use it. It looks a directory up as `<revision>:<path>/`, which Git answers only for a directory. `freshness-dependencies.ts` compares the working tree as well, before a draft is applied.
6. A no-change assessment covers a path the document connects to when the witness binds it either way, so it also settles the staleness report of a document that links a directory.

## Alternatives

- **Leave directories out of the witness.** A draft would survive the removal of a directory it still names.
- **Compare the list of names in the directory.** One new decision record changes that list, which is the case that failed.
- **Try another document after a superseded draft.** It hides the cost and still discards a correct judgment.

## Consequences

- A sentence that counts or lists what is in a directory is no longer judged again because of the reference alone. A changed file under the directory still raises its own suspicion through the relation web, and that path is then a connected change.
- A stored witness that holds a tree object differs once and is judged once more.
- A document that refers to a file that changes often is still judged again.

## Verification

`packages/repository-knowledge-runtime/test/maintenance-recovery.test.ts` shows that a witness survives a new file in a linked directory, committed or not, falls when the directory is removed, committed or not, and keeps the content of a directory that is itself a changed path. It also shows that a no-change assessment settles the staleness report of a document that links a directory, still after a new file there, and no longer after a file replaced the directory. `packages/repository-knowledge/test/document-lifecycle-evaluation.test.ts` shows that an assessment settles a document only while the path is a directory.

Not yet measured: applied, deferred, and newly stale documents over one day on an installed release.
