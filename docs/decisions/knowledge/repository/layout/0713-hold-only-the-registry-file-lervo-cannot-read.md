# ADR-0713: Hold only the registry file Lervo cannot read

Status: `accepted`
Decision date: 2026-12-04
Amends: [ADR-0658](../../../operations/storage/0658-name-what-stops-cas-retention-and-tombstone-what-it-prunes.md) (the reference walk enters only the store view's own `.lervo`)
Related: [ADR-0583](0583-hold-moves-that-overfill-a-directory-and-report-existing-overflow.md), [ADR-0687](../../store/0687-keep-lervo-knowledge-in-the-lervo-store-not-the-repository.md)

## Context

On 2026-12-03 and 2026-12-04, knowledge refresh in the `lervo` repository was blocked for more than four hours by two separate single files.

The first was one concept. On v0.83.0, `createRepositoryLayoutMigrationPlan` hashed every stored concept for the registry digest through a reader with a 256 KiB cap. The concept of `docs/knowledge/index.md`, `concept_af1498caa261a7030abb2e56.yaml`, was 272,440 bytes. `lervo migrate knowledge` failed as a whole with `knowledge_reconciliation_conflict` ("The knowledge registry cannot be read safely."). #1095 moved that reader to the shared 1 MiB concept reader. The plan still failed as a whole on a concept past 1 MiB, on a linked concept file, on a concept that changed while it was read, or on any concept that was no valid concept. In the same way, `loadStoredConcepts` read through links without a bound, a link in a registry directory failed its listing, and one unreadable legacy artifact or normalization record failed the plan.

The second was the store view. Under `store` authority, convergence runs in `.lervo/state/knowledge/store-view/tree`, a linked worktree of the checkout. `verifyConvergenceEffect` runs each delegated verification suite at that root. This repository's `repository.default.v9` starts with `scripts/distribution/prepare-isolated-verification-workspace.mjs`, which runs `pnpm install --frozen-lockfile --offline` whenever `.git` is a file, then `pnpm build`. In the view, `apps/cli/dist/bin.js` was built at 2026-12-03 18:52:37 local time, and `packages/writing-contract/node_modules/@lervo/event-contract` was a link in the view's tree. No agent session installed there. CAS retention walks the checkout's `.lervo` and descended into the whole view, its source tree included. It stopped at that link with `unsafe_reference`, and the observation named `.lervo/state/knowledge/store-view/tree/packages/writing-contract/node_modules/@lervo/event-contract`.

Owner rule `rule_71ba2fb3` requires that a check Lervo could not finish is never passed silently.

## Decision

### A registry file that cannot be read safely holds only its own item

A registry file is read as a regular file within its bound that does not change while it is read. It is opened without following a link and without waiting (`O_NONBLOCK`), so a FIFO is refused as no regular file instead of blocking the plan until a writer appears. A file that is a link, a special file, past its bound, changing, or no valid record is held: Lervo names it with its reason and holds only what depends on it.

| Reader                                                               | What one held file holds                                                                                                                                                                                                                                                                        |
| -------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `loadStoredConcepts`                                                 | That concept, returned with a null value and `heldReason`. It never reads through a link or past the 1 MiB bound.                                                                                                                                                                               |
| Registry digest, in the layout plan and in every structure operation | That concept's part of the digest. The material is `{file, heldReason}` in place of `{file, contentHash}`, so the digest changes when the file changes or becomes readable. A digest that holds nothing is unchanged.                                                                           |
| Layout plan document moves                                           | The moves of the document whose concept it is. The deferral reads `registry_unreadable`.                                                                                                                                                                                                        |
| Structural recompile in a plan                                       | Every operation on the held file itself. The plan neither reads nor rewrites a file it names held: a link would conflict with its output, and a regular file past its bound or invalid would be rebuilt from bytes Lervo did not read safely. Other outputs go on, and the plan is not blocked. |
| Legacy flat artifacts (machine moves)                                | That artifact's one move.                                                                                                                                                                                                                                                                       |
| Normalization records                                                | That record's ownership upgrade.                                                                                                                                                                                                                                                                |
| Registry directory inventory                                         | That entry: a link, a special file, an unsupported name, or a file in the wrong shard.                                                                                                                                                                                                          |
| Document move, split, merge, delete, instruction bridge              | The operation whose own document has the held concept, which is refused with the file and reason. An operation on any other document goes on.                                                                                                                                                   |
| Document size split                                                  | The document whose own concept is held, which stays whole and is listed in `failed` with the file and reason. The other documents still split.                                                                                                                                                  |

A concept belongs to a document when its file name is the concept ID the compiler derives from the document's source ID, or when the head of its file names the document's path. The head is read without following a link, at most 4 KiB, and `path` sorts before the long unit list, so the head still names the document of a concept past the bound. A linked file names its document only through its file name.

A plan with held files lists them in `heldRegistryItems`, each with `registry`, repository-relative `path`, `reason`, `holds` (`concept`, `machine_move`, or `ownership_upgrade`), and `documentPath` for a concept whose head names one. Any held file makes `coverage.complete` false. The plan ID binds the list only when it is not empty, so a plan that holds nothing keeps its ID. `lervo migrate knowledge`, `lervo upgrade`, and the terminal lifecycle inspection name each held file. Operating attention reports each one as the advisory `knowledge_registry_item_held`, which never gates.

A reader that must see every entry keeps failing as a whole: `listKnowledgeArtifactPaths` still refuses a registry with a held entry for every caller outside this table. An unreadable or linked registry directory, or a count past its bound, still fails the inventory.

### Verification stays in the view, and the walk leaves the view's source tree

Verification keeps running at the view root. Its result is evidence about the exact bytes of the view, and the view already keeps ignored state across moves (`git clean -fd`). Running the suite in another worktree would need a copy of the view's uncommitted effects and a second binding argument that the copy holds the same bytes. A gap in that argument would let verification pass bytes it never ran on. A suite that installs or builds leaves its ignored outputs in the view tree, as it does in any linked worktree.

The CAS reference walk therefore enters only the view's own `.lervo`, never its source tree, with the same exclusions as the checkout's: its `convergence-workspaces` and `indexes`. The checkout's own source tree was never a reference root, and the view's source tree is the same tree at the view's base. A link inside the view's `.lervo` still stops the pass, by name, because an unreadable reference source could name any object. For a collector, holding one item means deleting nothing while that stop is named.

The repository source scan already held one item: it records a link as one `unsupported` source, skips Git-ignored paths, and does not enter a nested working tree.

## States, privacy, and failure meaning

- New plan field `heldRegistryItems`, as above. Paths are repository-relative. Reasons are fixed phrases, such as `over the 1 MiB concept bound`, `symbolic link`, `changed while it was read`, `not a valid concept`, or `not a YAML mapping`. No file content, absolute path, or hash enters them.
- New deferral reason and resolution `registry_unreadable`. Readers of older plans see no new value.
- New attention advisory code `knowledge_registry_item_held`. It is non-gating, with at most 16 per report.
- No event type or payload field is added.
- A held file means that Lervo did not read that one file safely in this plan. The next refresh reads it again. The structural refresh that `lervo migrate knowledge` runs once the layout is current still rebuilds generated concepts as before.

## Consequences

- One oversized, linked, changing, or invalid registry file no longer stops `lervo migrate knowledge`, the layout plan, or structure operations on other documents.
- Installs and builds that a delegated suite runs in the view no longer stop CAS retention.
- The compiler still refuses to write a concept that would pass 1 MiB, and it names that concept and its document. That refusal stops the structural compile as a whole. Holding only that concept's output is a separate change to the compiler and its publication, recorded as a follow-up.

## Verification

- `packages/repository-knowledge/test/repository-layout-migration.test.ts` covers four cases. A valid concept past 1 MiB defers only its document's move, the plan writes nothing to that file, and the digest binds its reason. A linked concept file holds its document's move without blocking the plan. A linked legacy artifact holds its one move. `node_modules` links in the scanned tree leave the plan unchanged. On the code before this decision, the first three failed the whole plan.
- `packages/repository-knowledge-runtime/test/cas-retention-reference-walk.test.ts` covers two cases. The walk passes `node_modules` links in the view tree and still keeps an object named only in the view's `.lervo`. A link inside the view's `.lervo` still stops the pass by name. On the code before this decision, the first case stopped with `unsafe_reference`.
- `packages/repository-knowledge/test/document-structure-move.test.ts` covers two cases. A move of one document goes on while another document's concept is past the bound or a link. A move of that other document is refused with its concept file and reason.
- `packages/repository-knowledge/test/store-reader.test.ts` and `artifact-paths.test.ts` cover the loader and the inventory holding each file by path and reason, and a FIFO in the concept registry held within two seconds instead of blocking.
- `apps/cli/test/registry-hold-report.test.ts` covers the upgrade stage, text lines, and attention advisories.
