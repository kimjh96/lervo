# ADR-1027: Keep the core and CLI wording in one message catalog

Status: `accepted`
Decision date: 2026-12-27
Related: [ADE convention, Localization](../../foundation/ade-convention.md#localization); `pli_4013b8a8c3cb2b68d4dab135`

## Context

The owner's rules ask that every sentence a person reads comes from an ICU message catalog, with a stable ID and a description, and is never joined from fragments. The ADE has such a catalog. The core and the CLI have none, so each module writes its sentences in code, and plurals and optional parts are joined by hand. An audit of code on main judged 11 such places to break the rules.

The ADE turns codes from the core into its own text. The texts here are different: the CLI prints them, and a work record stores them as its title and its finishing condition. They have no later reader that could word them.

## Decision

1. **`@lervo/message-catalog` owns this wording.** `packages/message-catalog/src/messages.en.json` maps an ID to its `defaultMessage` and `description`, the form the ADE's catalog has. English is the only catalog.
2. **A caller passes an ID and values.** `messageText(id, values)` returns the text. Which plural to use, and what a sentence says when something is unknown or absent, is in the message. The caller only names the case.
3. **It is a package of its own that depends on no Lervo package.** The domain (`@lervo/repository-knowledge`) and the CLI both read it, so dependencies still point inward.
4. **A message is parsed at its first use** by `intl-messageformat`, the formatter `react-intl` already brings to the ADE. A command pays only for the messages it shows.
5. **A stored text stays as it was written.** A record keeps the title it was given. A later wording changes only new records, and nothing reads a title back to decide something.
6. **Numbers are passed as `{n}`, never as `#`.** `#` groups digits (`1,000`), and these lines show plain ones.
7. **New wording in code is refused.** `scripts/quality/check-inline-wording.mjs` reads the core and CLI files a change touched, where it left its base and at its head, and refuses each prose text the head holds more often than the base. A text that moved is not new; a reworded or copied one is. It runs before a push and in the pull request's quality job. `packages/ui` and `packages/catalog` follow the ADE convention and are left out.
8. **Text no person reads says so where it is declared.** A code, an identifier, a prompt for a model, and a line that only a program reads stay with their owners. Prose among them carries a JSDoc tag on its declaration: `@reader model <reason>` or `@reader program <reason>`. A name cannot tell this: 788 texts sit under a name such as `instruction` or `schema`, and 40 of them, read by hand, mixed prompts, errors, schema titles, and command output. A tag with another reader or no reason fails the check.

## Rejected alternatives

- **Constants in each file.** They give the text a name, but plurals and optional parts stay joined in code.
- **A catalog in `apps/cli`.** The domain writes some of these texts and cannot import an app.
- **A catalog in each package.** The same term would be worded in several places.
- **The ADE's catalog.** The ADE may not import Lervo packages other than the session-host contract, and its catalog is compiled into the app.
- **`packages/catalog`.** That is the design system's component catalog.
- **A catalog compiled at build time.** It saves the parser, but adds a generated file and a build step. The parser and the catalog are 40,480 of the 3,336,207 bytes of `terminal-hook.js` and 85,610 of the 16,095,216 bytes of `repository-runtime.js`. In 40 new Node processes on a busy Mac (load average 28), loading the package took a median of 9 ms (p95 27 ms) and the first text, the longest message, 23 ms (p95 93 ms); the same text again took 0.03 ms. The check before a tool call shows one text of this catalog, and only when the store was held too long to record what it gave. These are source measurements; the installed product was not measured.

## What is moved, and what is left

The 11 audited places are moved. Their output was compared with the old code over 420,039 combinations of values, and every text was the same. The health line then changed in one way: a missing count reads `unknown`, where the old code printed `undefined`.

The rest of the core and CLI still words its text in code. `node scripts/quality/check-inline-wording.mjs --count` counts the string and template literals that read as prose: a run of three or more words, which a value, a number, or punctuation between them does not end. SQL, quoted code, and lines that are one `lervo` command are left out; a line that starts with `lervo` and ends as a sentence does is counted, and one that ends in an ellipsis is a command. An option such as `--from` is a word of the run when its line ends as a sentence does, and ends the run otherwise. On 2026-12-27, before any text carried a tag, it found 8,589 in `apps/cli` and the core packages:

| Source                                      | In a `throw` | Elsewhere |
| ------------------------------------------- | -----------: | --------: |
| `apps/cli/src`                              |          982 |     2,722 |
| `packages/repository-knowledge/src`         |          427 |       683 |
| `packages/repository-knowledge-runtime/src` |          244 |       266 |
| The other core packages                     |        1,909 |     1,356 |
| All                                         |        3,562 |     5,027 |

Who reads them was sorted by hand in a random sample of 400. It was drawn from the 8,453 texts an earlier reading found, which ended a run at a value or a number: 3,540 in a `throw` and 4,913 elsewhere. The 169 in a `throw` were counted as text for a person without a closer look. Of the 231 others, 188 were for a person, 31 for a model, and 12 for a program. Scaled to those 8,453, with 95% bounds for the 4,913 outside a `throw`:

| Reader  | Estimate | Bounds         |
| ------- | -------: | -------------- |
| Person  |    7,538 | 7,267 to 7,759 |
| Model   |      659 | 473 to 905     |
| Program |      255 | 147 to 435     |

The wider reading added 136 texts and lost none. 34 of the 136 were read, and all were for a person; the other 102 were not sorted. One reader did the sorting, so the bounds hold the chance of the draw and not a wrong sorting. One text can be several literals. `pli_5100819eab78cdcd27fbf6b9` holds the rest; the count gives exact numbers per reader as texts are moved or tagged.

### Moved since that count

`node scripts/quality/check-inline-wording.mjs --count` before and after each part, over all core and CLI source:

| Part                                                                                                 | Messages | Before | After |
| ---------------------------------------------------------------------------------------------------- | -------: | -----: | ----: |
| `lervo work`: its usage notes, refusals, answers of a change, list labels                            |       95 |  8,588 | 8,497 |
| The words of a `lervo work` change, its lock, an unrecorded delivery, and the Git hook's own refusal |       11 |  8,497 | 8,486 |
| `lervo work wait`, held agents, `--from`, recorded runs, and the hints of the work list              |       53 |  8,486 | 8,422 |
| The refusals of a wrong `lervo workspace start` or `open` line                                       |        5 |  8,434 | 8,426 |

The syntax lines of a usage stay in code: they are what a person types, not wording. A usage is made when it is shown, so a command that needs none does not format its messages. The output of `lervo work` was compared over 1,452 cases before and after; only the usage's note on `wait` changed, from five wrapped lines to one. In 40 new Node processes at load average 20, loading the package took a median of 5.5 ms (p95 10.7 ms), the first list of one record 3.5 ms (p95 40.5 ms), and the usage after it 1.0 ms (p95 6.4 ms), measured on the source build. In the second part, the nine texts of a change's words and the lock's were compared with the old code. They are the same, except that three or more called agents are now named "A, B, and C" instead of "A and B and C"; the hook's refusal gained its code and next step. One text is marked `@reader program`: the Git hook's script, which the shell runs.

In the third part, 241 cases of `apps/cli/src/work-wait.ts`, `work-wait-text.ts`, `work-wait-landed.ts`, `work-held-target.ts`, `work-named-origin-text.ts`, `work-own-records.ts`, and `work-run-subject.ts` were compared on the source build. One text changed: an agent whose conversation was removed or that was retired "is held because its conversation was removed or it was retired", where it read "is held by its conversation was removed or it was retired". The two failures of `lervo work wait --run`, a program that does not start and a wait that is not saved, were not among the cases: their messages were compared with the old source text, and are the same.

Until the fourth part, an option always ended the run, so `--lead needs --started-by.` was not counted. Counting it found 12 more texts at `57d8136d5`, all sentences for a person, and lost none; that is why the fourth part starts at 8,434. The same rule without the sentence's end would have found 22, 8 of them commands or scripts such as `git ls-files --others --ignored`. The eight refusals of the fourth part read as before.

## Consequences

- The CLI bundle now holds four more outside packages: `intl-messageformat` (BSD-3-Clause) and three `@formatjs` packages (MIT). `scripts/shared/release-artifact-manifest.mjs` names them in the approved list.
- Rewording a sentence that still stands in code moves it to the catalog. Replayed over the 80 merges on `main` that end at `2d52a36d9`, the check would have refused 18 of the 40 that touched these files, with 277 texts, 18 of them in a `throw`. It would refuse 8 of the 33 pull requests open on 2026-12-27, so it lands after them, or after their authors have moved those texts.
- It keeps no list of the places above. A shared list would make pull requests collide, as [ADR-0889](../operations/services/continuous-integration/0889-hold-only-the-pull-requests-a-list-entry-names.md) found for another one.
- It does not see a text of fewer than three words, so a short label or a sentence joined from shorter fragments passes. It does not see text between JSX tags, in a regular expression, or in a script other than Latin either. Reading two words as prose would have added 351 texts, with names such as `coalesce(...)` among them. A review still looks for what the check does not see.
- A value the shown text needs and does not get is an error, so `packages/message-catalog/test/message-text.test.ts` holds values for every message and formats each one.
