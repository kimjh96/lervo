# ADR-1113: Tell a path made of words from a secret and mark what is withheld

Status: `accepted`
Decision date: 2026-12-29
Amends: [ADR-0921](0921-show-what-a-failed-verification-command-printed.md) (a long path in the output shows as a mark)
Amended by: [ADR-1144](../../repository/canonicalization/patterns/1144-learn-no-skills-from-practice.md) (skill learning, the first two places below, is removed)
Related: [ADR-0563](../../../foundation/0563-keep-the-plan-in-a-ledger-lervo-owns-and-check-it-at-every-stop.md) (the plan ledger), [plan ledger](../../../../specifications/knowledge/plan-ledger.md), [failure fidelity](../../../../specifications/coordination/node-change-driven-work/repository-replicas/failure-fidelity.md), `pli_ee139e87`

## Context

Lervo's diagnostic redaction takes any unbroken run of 40 or more letters, digits, `/`, `+`, `_`, or `-` for a secret. Repository paths are such runs. Of the 23,289 files tracked by the owner's seven repositories on 2026-12-29, 14,403 (62%) held one.

The rule reaches four places, read from the code:

| Place                                                                 | What a long path did                                                                                                                    |
| --------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------- |
| Skill learning (`practice-*`)                                         | Dropped the whole line of an owner rule that named it: 90 lines of 55 rules in 7 repositories, counting the few that name a home folder |
| The work before an owner turn, sent with its assessment               | Left all of that work out. Only skill learning reads it                                                                                 |
| The title of planned work an owner turn's assessment found            | Dropped the item, without a sign                                                                                                        |
| The output of a failed check (ADR-0921), and Git's error of a replica | Showed `[redacted:opaque]` where the failing file's path stood                                                                          |

It does not reach the owner rules an assessment compares with, the owner's words it learns from, or the judgment of a turn against its rules. None of them passes through this redaction, so no rule was learned or judged with a line missing.

How many planned items were dropped is unknown, because nothing recorded it. Of the 1,322 items captured from conversations in the four repositories that have any, 11 name a path.

## Decision

1. **A run made of words is not a secret.** A run is split at `/`, `_`, and `-`. It stays when every part is a word of at most 32 characters: letters in one case with a capital only where a word starts, and at most two digits after it, or a number of at most eight digits. At least one part must hold three lower-case letters in a row, which every path has, so a recovery key of digit or capital groups is still redacted. `packages/event-contract/src/diagnostic-text-redaction.ts` owns this, for every caller.
2. **All other tests stay**: private-key blocks, credentials in a URL, authorization schemes, values named by a sensitive key, known token forms, and the removal of lines with a home folder.
   - Since `pli_c6da0c22` (2026-12-31) a sensitive name is found wherever it stands: behind another name (`Error: password=…`), in quotes (`{"password": "…"}`), and in JSON inside JSON. Before, the first name took the second as its value, and a quoted name was not read as one. A quoted value goes to its closing quote, or to the end of its line when the text was cut before that quote. A sensitive name in a value's place takes its own value along (`secrets: token: …`); any other word there is the value itself, since padded base64 ends as a name's separator does.
3. **Planned work is kept with a mark.** A credential in a title becomes `[redacted:token]` or its like, and a home folder `[redacted:home]`. When private text would still be left, the title is `[redacted:title]`. The item stays on the ledger, so a person can see that something was withheld.

## Measurement

- Of the 14,403 tracked paths that were taken for secrets, 13,798 (96%) now stay. Nearly all of the other 605 hold a generated ID or a digest.
- Of 300,000 random strings of each kind, those let through were: 0 of 40 base64 characters, 1 of 43 base64url characters, 0 of 40 letters, and 0 of 40 lower-case letters and digits. Of 100,000 keys of each of three shapes, eight groups of six digits, six of eight digits, and eight of five capitals, none is let through; before the lower-case rule all were.

Script: `~/.lervo/audits/juno/pli_ee139e87/shape.py`.

- Names behind names, on 2026-12-31. Of 833,142 random texts of names, quotes, separators, and one value, 3 show the value now and did not before; each holds a doubled separator or an empty quoted value with text joined behind a brace. Of 60,000 texts with a random base64 token before the next name, none shows that name's value, before or after. Of 400,000 texts Orin built, none shows a value it hid before; 378,805 showed one before and 53,952 do now.
- Of 21,516 tracked paths of seven repositories, 311 hold a mark before and after. Of 2,565,525 lines of their text, 13,511 held one before and 13,997 after; most of the added ones are quoted names in JSON.

Scripts: `probe.mjs`, `fuzz.mjs`, `base64.mjs`, `orin/shapes.mjs`, and `repos.mjs` in `~/.lervo/audits/juno/pli_c6da0c22/`.

## Alternatives not taken

- **List the paths or folders to let through.** The list would grow with every repository.
- **Ask whether the path is tracked.** The redaction also reads another host's error and the output of a command in a checkout that is gone, so it has no repository to ask.
- **Measure how random the run is.** A threshold is harder to explain than what a word is, and a digest beside a long path passes it.

## Consequences

- A passphrase of 40 characters or more made of plain words is no longer redacted where nothing names it a secret. After `password=`, `token:`, or their like it still is. The same holds for a key of ten groups of four lower-case letters, and for a random run of at most 32 letters in one case that follows a path (Orin, 4,000 of 4,000 each); 26 of 4,000 runs of 24 letters in both cases passed there.
- Some named values still show, as they did before. Of Orin's 67 written shapes 31 do, among them `--password hunter22`, `Password for bo: hunter22`, `curl -u bo:hunter22`, a YAML block after `password: |`, the names `pwd`, `passwd`, and `pass`, the second value of a list, a name that is not sensitive between the two (`token: x: hunter22`), and JSON inside JSON inside JSON.
- A path that ends in a generated ID, such as a rule's own file, is still redacted.
- Two items whose titles are withheld whole, under one parent, count as the same work.

## Verification

- `packages/event-contract/test/diagnostic-text-redaction.test.ts`: paths and names that stay, secrets that do not, and a sensitive name behind another one.
- `packages/repository-knowledge/test/private-text.test.ts`: a rule's line with a long path stays, and a line with a home folder goes.
- `packages/repository-knowledge-runtime/test/plan-ledger-capture.test.ts` and `packages/repository-knowledge-runtime/test/instruction-capture-stage.test.ts`: the marks in a title.
- After release and install: a failed check's output names the file it failed on.
