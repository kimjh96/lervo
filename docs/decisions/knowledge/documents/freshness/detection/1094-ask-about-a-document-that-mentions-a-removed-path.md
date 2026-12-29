# ADR-1094: Ask about a document that mentions a removed path

Status: `accepted`
Decision date: 2026-12-29
Amends: [ADR-1066](../1066-ask-about-a-document-that-states-a-removed-code-name.md) (what counts as a name a document states)
Amended by: [ADR-1100](1100-leave-files-the-policy-excludes-out-of-the-evidence-lervo-searches-for.md) (decision 5: which moved and same-named files are named)
Related: [ADR-0558](../0558-treat-never-tracked-path-mentions-as-not-removed.md) (a path that was never tracked is not removed), [ADR-0716](../0716-check-living-documents-at-the-commit-and-turn-that-change-what-they-name.md) (the check at the change)

## Context

ADR-0716 asks about a document when a commit deletes a path that the document mentions. A deletion that no check saw is never looked at again, and only a repository entrypoint gets a finding for a missing path in a code span. ADR-1066 closed the same gap for code names and left paths out.

On `0066a05c09`, 11 of the living documents of this repository mention a path that existed when the line was written and is gone. In the axli repository 3 do. None had a finding for it.

## Decision

1. **A path is a stated name.** A whole code span that is a path from the repository's root counts beside code names, in the same check, the same `removedNames[]`, and the same `code_name_removed` reason. It has at least two plain segments. A position such as `:12` and a closing slash are not part of it. Globs, placeholders, URLs, and absolute, relative, or home paths do not count.
2. **Gone means that the commit's tree could hold the path and does not.** The whole tree is asked, with links and what the scanner leaves out. It cannot tell what stands below a link or a submodule, and a path that Git ignores is not meant to be in any commit, so neither is called gone, whether or not the checkout has it. Git refuses a whole question when one of its paths is at or behind a link of the checkout, so those paths are left out before it is asked. When it still refuses, the question is halved until the refused path stands alone, and the others keep their answers.
3. **Removed means that it was there when the line was written.** Blame gives the writing commit, as for code names, and Git is asked for the path in that commit. A path that was not there, such as a build output, a file of another repository, or a plan, is `never`, and nobody is asked. This is ADR-0558's rule at the time of the line.
4. **The path is its own source.** `heldIn` is the path. One that the scanner leaves out, that the evidence policy bars, or whose name marks a possible secret is not asked about.
5. **The evidence says where it went.** It names the commit that deleted the path, up to 5 files of it that this commit renamed, with a count of the rest, and the current files of the same name. Files that the policy excludes are not named ([ADR-1100](1100-leave-files-the-policy-excludes-out-of-the-evidence-lervo-searches-for.md)). No file text is sent for it.

`packages/repository-knowledge/src/document-named-identifiers.ts` owns which spans are paths, `packages/repository-knowledge/src/document-gone-paths.ts` whether one is gone, `packages/repository-knowledge/src/document-code-name-history.ts` whether it was there, and `packages/repository-knowledge-runtime/src/freshness-name-removal.ts` the evidence. The kept state is read again once, because its rules changed.

## Alternatives rejected

- **Ask about every missing path.** Most missing paths in this repository were never there, so most questions would have nothing to correct.
- **A finding of its own.** It would repeat the dating, the kept answers, the paging, and the assessment of ADR-1066 for the same question.
- **Ask Git about each path by itself.** One question for all paths of a commit takes one process.

## Consequences

- 11 more documents are asked about here and 3 in axli. In 6 of the 11 the path is `docs/instructions/generated`, which ADR-0687 emptied. Some of these lines describe the earlier place on purpose, and a verified no-change answer settles them once.
- The first check of `0066a05c09` without kept state took 37.4 seconds, and 26.0 seconds without paths, once each on a busy host (load above 30). With kept state both took under 0.7 seconds. Dating still stops after 20 seconds per observation and goes on in the next one.
- Of 600 paths in a new repository, 100 behind a link: Git was asked until each stood alone, which took 17.0 and 16.0 seconds. With links left out first it took 38 and 24 ms, on the same host minutes apart (load about 20).

## Limits

- A path in prose, in a fence, or inside a longer span is not checked. A link to a missing file is the link check's.
- A path with a character outside ASCII letters, digits, `_`, `-`, `.`, and `@`, such as a Korean name, `[id]`, or `+`, and one with an anchor such as `#L3`, is not checked.
- A path that is really gone is not asked about, or counted, while it stands below a link or a submodule, a link of the checkout stands in its place, or an ignore rule covers it. The ignore rules are those of the checkout, with the user's own.
- A removed file whose name an ignore rule keeps for folders, such as `tools/build` under `build/`, is not asked about.
- A path relative to a package, such as `src/index.ts` under `packages/core`, is `never`.
- A line written before its file existed is `never`, also when the file came and went later.
- A path that was moved more than once shows the first move; the current files of its name may show the last place.
- `lervo knowledge freshness confirm` answers a suspicion, not a removed path, as with code names.
- How many of these documents an installed release corrects is unknown.

## Verification

- `packages/repository-knowledge/test/document-named-identifiers.test.ts`: which spans are paths.
- `packages/repository-knowledge/test/document-code-names.test.ts`: files, folders, documents, and links in real Git repositories; paths that were never there, that came back, that the scanner leaves out, that may hold secrets, that stand below a link or a submodule, that Git ignores, and a cut history.
- `packages/repository-knowledge/test/document-gone-paths.test.ts`: one question however many paths stand at or behind a link, and a path that Git refuses for another reason.
- `packages/repository-knowledge-runtime/test/freshness-removed-names.test.ts`: the commit, the moved files and their count, possible secrets, and the finding with its bundle.
