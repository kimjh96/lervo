# ADR-0889: Hold only the pull requests a list entry names

Status: `accepted`
Decision date: 2026-12-22
Amends: [ADR-0786](0786-verify-open-pull-requests-again-when-main-changes-what-they-touch.md), decision 1; [Code quality and commit CI](../../../../foundation/code-quality-and-commit-ci.md), "The merge a pull request run verifies"
Amended by: [ADR-1086](../merge-admission/1086-hold-a-landing-only-for-a-change-of-main-that-can-break-it.md) (decisions 1 and 4: `scripts/code-convention-reviews.json` is a fourth list)
Related: [ADR-0802](0802-let-a-hold-name-its-run-and-sweep-ended-runs-instead-of-waiting-on-a-runner.md), [ADR-0828](0828-verify-a-pull-request-on-its-current-base-and-hold-base-changes-no-event-reported.md), `pli_c43a94c214fa33655e2fde2e`, `pli_b19ea2f684e7a345e8a4ec2e`

## Context

A push to `main` that changes a shared input holds every open pull request and runs its Code quality again (ADR-0786). Three of the shared inputs are lists with one entry per path:

- `.prettierignore` ends with a generated block of documents whose bytes are frozen, each with its hash.
- `scripts/quality/function-length-baseline.json` records the length of each function over the limit, keyed by its file and name.
- `scripts/quality/idle-timer-allowlist.json` gives the kind, count, and reason of each timer a source file may keep, in entries that each name the file. This decision first left it out; it was added on 2026-12-26.

An ordinary change to a frozen document or a long function also changes its entry, so it held every open pull request.

- **What happened.** #2026 passed all six test shards at 11:44Z on 2026-12-22. #2030 then merged as `9d2c36f62`. Its only shared inputs were these two lists: it removed the entry of one document and changed the entries of one source file. #2026 touches neither path, and started over.
- **How often.** In the seven days to 2026-12-22T14:21Z, 47 of 303 merges to `main` changed a shared input. 35 of the 47 changed only these two lists, and all 35 changed only entries.
- **What the third list cost.** 40 pushes to `main` between 10:22Z and 20:24Z on 2026-12-25 held 187 heads. Two of them, `1b5f9d8fc` and `fd9726a80`, held all 34 and all 22 open heads, only because they changed entries of the idle timer allowlist. #2417 passed four times that day and shares no path with either push; `1b5f9d8fc` merged while its second pass ran.

- **A pull request that changed the same list was still held.** Two pull requests that each add their own entry share the list's path, so `same_path` held one for the other's entry. Replayed on 2026-12-27 over the 60 newest hold runs, in which 41 pushes held 444 heads, 17 heads were held for nothing but such a list (`pli_fbee5c45414411fc54400426`).

## Decision

1. **A list change selects by the paths its entries name.** When every shared input a push changed is one of the three lists, and each changed only in its entries, the push does not select every pull request. It selects each pull request that changed a path other than such a list that the push changed (`same_path`), and each that changed a file an added, removed, or changed entry names, or a file below a folder it names (`listed_path`). A pull request that changed the same list is selected by the entries it changed itself: when one of them names a path the push changed or a path an entry of the push names, or a folder above or below one, or when its own change to the list is more than entries or cannot be read.
2. **Every other change to a list still selects all.** That is a changed ignore rule outside the frozen block, a block added or removed, a changed entry that is a pattern or not a path from the root, another field of the baseline or the allowlist, such as its `scope`, a key or an entry without a path, and invalid JSON. A list GitHub does not return, including one over 1 MB, is treated the same way, and the job logs why.
3. **Another shared input in the same push still selects all.** The lists are then not read.
4. **Each list's own module says what changed.** `lib/frozen-format-list.mjs`, `lib/function-length-baseline.mjs`, and `lib/idle-timer-allowlist.mjs` each compare two texts of their list. `lib/ci-main-moved-list-inputs.mjs` reads the texts at the push's `before` and `after`. None of them needs an installed package, because the `hold` job installs none.

This is safe because an entry is read only for its own path. A frozen entry decides the format and hash checks of the document it names. A baseline entry decides the length check of functions in the file it names. An allowlist entry decides which timers the file it names may keep, and whether the entry is stale. A pull request that did not change that path merges into the same bytes and the same entry that `main` has, so those checks give it `main`'s own result.

One case is outside this reasoning: a pull request that changes how a check works, such as `.prettierrc.json` or a check script. Its rules can judge a path it did not change, so a new entry on `main` can turn it red, and this push does not run it again. The limit is older than this decision: ADR-0786 does not select such a pull request for a push that changes only ordinary files either. The Code quality run on `main` after the merge is the check left for it.

## Consequences

- **Fewer runs start over.** Replaying the 35 pushes against the pull requests open at the time selects 173 instead of 591. 138 of the 173 share a path. The other 35 changed over 100 files, and the replay read only the first 100, so it counts them as selected. `9d2c36f62` selects 4 instead of 17, and `531b43b47` 9 instead of 18. The replay used each pull request's files and base as they were later on 2026-12-22, so the counts are estimates.
- **The third list selects fewer heads too.** Replayed with the later heads of the pull requests GitHub still lists among its newest 130, `1b5f9d8fc` selects 7 of 26 and `fd9726a80` 1 of the 16 that could be read. The counts are estimates, and older open pull requests are not in them.
- **The other shared inputs are unchanged.** The remaining 12 pushes of that week made 169 selections. How those runs queue is `pli_3a7f8eab5434e416b459fec5`.
- **The list path alone holds fewer heads.** The same replay of 2026-12-27 selects 423 heads instead of 440. That is 4%. The 440 came from shared paths (192), ADE inputs (144), and other shared inputs (104).
- **A push that changed only lists costs two more API reads per list,** and two more for each open pull request that changed the same list. A spent budget still stops the job at the release reserve (ADR-0718).
- **A new list is not covered by itself.** Another shared input that becomes a list of paths holds every pull request until its comparison is added beside these three.
- **On `main`, no head was held for the list path alone.** The rule merged as `ed153193f` at 04:20Z on 2026-12-27. The same replay over the 60 hold runs of the next 24 hours, in which 58 pushes held 691 heads, finds 0 such heads among the 660 it can explain, against 17 of 440 before. It cannot explain 31. 30 are #2623, which changed over 600 files, more than the 300 GitHub lists, so its files were unknown and every push held it. The last is #2572, held by a push that changed no list; its reason is unknown.
- **The rule spared about 14 holds that day.** Five pushes whose only shared inputs were list entries would have held 14 more heads under the earlier rule. This is an estimate: a head that was not held is not in the log, so the replay took the nearest one the log names, or the pull request's last.

## Verification

- `scripts/quality/test/ci-main-moved.test.mjs` replays the first two pushes through `hold` with the recorded files of #2026, #2031, #2032, and #2041 and excerpts of both lists. `9d2c36f62` holds only #2041. `531b43b47` holds #2026, #2032, and #2041, which share a path with it, and not #2031. When the lists are ignored, as before this decision, both replays fail. It also replays `fd9726a80` with the files of #2417, #2442, and #2451: only #2451 is held, by a shared path, and a changed `scope` holds all three.
- The same file checks `listed_path` for a file and a folder. It checks that every pull request is held for another ignore rule, another limit, missing content, and a refused read. It also checks that a push with another shared input reads no list, and that a spent budget stops the job.
- The same file checks a pull request that changed the pushed list: other entries are not held; the same entry, an entry that names a pushed file, a change beyond the entries, and a list that cannot be read are.
- `scripts/quality/test/frozen-format-list.test.mjs`, `scripts/quality/test/function-length-baseline.test.mjs`, and `scripts/quality/test/idle-timer-allowlist.test.mjs` check which paths each comparison names and when it names none.
