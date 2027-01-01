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

A code, an identifier, a prompt for a model, and a line of a log that only a program reads are not wording of this kind and stay with their owners.

## Rejected alternatives

- **Constants in each file.** They give the text a name, but plurals and optional parts stay joined in code.
- **A catalog in `apps/cli`.** The domain writes some of these texts and cannot import an app.
- **A catalog in each package.** The same term would be worded in several places.
- **The ADE's catalog.** The ADE may not import Lervo packages other than the session-host contract, and its catalog is compiled into the app.
- **`packages/catalog`.** That is the design system's component catalog.
- **A catalog compiled at build time.** It saves the parser, but adds a generated file and a build step. The parser and the catalog are 40,480 of the 3,336,207 bytes of `terminal-hook.js` and 85,610 of the 16,095,216 bytes of `repository-runtime.js`. In 40 new Node processes on a busy Mac (load average 28), loading the package took a median of 9 ms (p95 27 ms) and the first text, the longest message, 23 ms (p95 93 ms); the same text again took 0.03 ms. No text of this catalog is in the check before a tool call. These are source measurements; the installed product was not measured.

## What is moved, and what is left

The 11 audited places are moved. Their output was compared with the old code over 420,039 combinations of values, and every text was the same. The health line then changed in one way: a missing count reads `unknown`, where the old code printed `undefined`.

The rest of the core and CLI still words its text in code. A count on 2026-12-27 of string and template literals that read as prose (three or more words in a row, SQL left out) found:

| Source                              | In a `throw` | Elsewhere | Files with one elsewhere |
| ----------------------------------- | -----------: | --------: | -----------------------: |
| `apps/cli/src`                      |          971 |     3,056 |             455 of 1,137 |
| `packages/repository-knowledge/src` |          428 |       700 |               121 of 489 |

These are upper bounds of what is left to move, not a count of broken rules. They include prompts for models and texts only programs read, one text can be several literals, and other packages were not counted. `pli_5100819eab78cdcd27fbf6b9` holds the rest.

Moved since that count:

| Part                                                                                                 | Messages |
| ---------------------------------------------------------------------------------------------------- | -------: |
| `lervo work`: its usage notes, wrong command lines, refusals, answers of a change, and list headings |       99 |

These are `apps/cli/src/work-command-arguments.ts`, `apps/cli/src/work-command-moves.ts`, `apps/cli/src/work-command-text.ts`, and `apps/cli/src/work-move-arguments.ts`; `apps/cli/src/work-command.ts` held no wording. The usage of `lervo work` has a file of its own now, `apps/cli/src/work-command-usage.ts`. The syntax lines of a usage stay in code, because they are what a person types. The usage is made when it is shown, so a command that needs none does not format it. Its output was compared with the old code on 2027-01-01 over 111,930 command lines, which gave 271 different answers, and 2,102 answers of changes, refusals, and lists. Only the usage's note on `wait` changed: five wrapped lines became one, with the same words. What other files of `lervo work` say, such as the hints beside a record and the form of `--from`, is not moved yet (`pli_bb5dc42f05ade595908be54b`).

## Consequences

- The CLI bundle now holds four more outside packages: `intl-messageformat` (BSD-3-Clause) and three `@formatjs` packages (MIT). `scripts/shared/release-artifact-manifest.mjs` names them in the approved list.
- New wording in the core and the CLI goes into the catalog. No lint rule holds this yet: a rule would refuse the thousands of places above.
- A value the shown text needs and does not get is an error, so `packages/message-catalog/test/message-text.test.ts` holds values for every message and formats each one.
