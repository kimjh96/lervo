# No patchwork or hardcoding

Status: `active`
As of: 2026-12-09

This part of the [code convention](../code-convention.md) applies owner rule `rule_aef224f3`: do not build cages that enumerate bypass paths, and do not fix problems with case-by-case hardcoding. A fix removes the cause that produced the observed failure, so the next failure of the same kind cannot happen. It does not add one more case for the failure that was seen.

## H1. Guard the state, not the text of a command

A guard reads the state or effect it protects. It never recognizes the command, program, or syntax that might produce the effect, because every other way to produce it passes.

- **Wrong:** the release-held and checkout-merge-hold hooks recognized a `gh pr merge` command to keep main from carrying an untagged release, and a work record landed only when its turn ran that command. [ADR-0712](../../decisions/operations/services/continuous-integration/0712-release-from-a-verified-commit-and-never-cancel-a-main-check.md) matched the pull request number, and [ADR-0725](../../decisions/operations/services/continuous-integration/0725-test-what-a-pull-request-affects-guard-main-and-merge-a-release-only-up-to-date.md) added the branch name and `--repo`. A merge from the web page, the API, or an auto-merge still passed, and each new spelling needed another case.
- **Right:** fix the state the guard protects. `90a275ffd` tags ADE releases before merge, as [ADR-0767](../../decisions/operations/services/continuous-integration/0767-tag-a-pinned-release-candidate-before-it-merges-and-never-hold-main.md) does for CLI releases, and drops the hooks. `eecdfe2f6` lands a work record by the branch heads its agent pushed, so every merge path lands it.
- **Same class:** a decision recovered by matching free text instead of a typed field; see [design patterns P3](design-patterns.md#p3-carry-a-decision-in-a-typed-field-of-the-contract).

## H2. Observe the effect instead of predicting it

When a check must know what a call did, it reads the effect the call left. It does not parse every program that can run another program to predict the effect in advance.

- **Wrong:** owner-rule denials in `packages/adapter-contract` read a shell command to predict which paths it touches. Each review found another form that ran code unseen, and each fix added it: `sh -c`, `eval`, here-documents, `xargs`, and program paths (Orin, #1390, `eaa2089bf`), then zsh re-evaluated values, made program names, and glob qualifiers (`b1b94d5a2`), then PowerShell `-EncodedCommand` (`06ccb105c`), and more than ten further commits. A shell function body (`pli_8cda3a21`) is the next case of the same list. The list also failed the other way: `a951355a4` and `1888712ca` stopped it reading `--repo kimjh96/lervo` as a written file and refusing ordinary calls.
- **Right:** `ef1e5988c` (Bora, #1539) audits denied effects from evidence other than the call's text, and `9f578aed9` judges a denied directory by the changes found under it when the call ends. A change is the call's miss when the call's evidence names it, and any other change is counted visibly as unattributed, not guessed.

## H3. Use the system's own implementation of its semantics

When code must agree with how a parser, resolver, shell, or tool reads something, it calls that implementation. A hand imitation diverges one edge case at a time, and review finds each edge case separately.

- **Wrong:** the long-module check read a re-export facade with a hand lexer and normalized its specifier as a plain path. Orin found, one at a time (`pli_4c1e9213`), a line comment that JavaScript also ends at `\r`, U+2028, and U+2029; comment openers inside strings; and `%2e%2e` in a specifier, which Node resolves as `..`. The ADE motion check's hand reading of CSS repeated the pattern: one commit each for case, vendor prefixes, custom-property suffixes, and commas inside selectors (`fb6636e6a`, `525d71e77`, and six more).
- **Right:** `e200b29d1` reads the module with the TypeScript parser, and `6a2bc6c6e` resolves the specifier with `new URL` against the module's URL, as Node does. Both remove the whole class of lexer and path-spelling differences.

## H4. Fail visibly on what the code does not understand

Code that classifies input names the safe outcome for anything it does not recognize. It never lists the known bad cases and passes the rest, and it never passes a check it could not finish (owner rule `rule_71ba2fb3`).

- **Wrong:** the shell reading in `packages/adapter-contract` "knew the forms that run code by a list and passed the rest as read" (`b1b94d5a2`). Every form missing from the list ran unseen until a review named it.
- **Right:** the same commit hides any command the reader cannot settle, such as a value zsh evaluates again, so an unknown form stops the claim it would have made instead of passing.

## H5. Name each value once, in the contract that owns it

A limit, path, name, or identifier that more than one place depends on is defined once by the contract that owns its meaning and imported everywhere else. A literal copy is a second definition that drifts. Code never names one particular agent, repository, user, or observed instance to make a case pass.

- **Wrong:** the 128 KiB bound `131072` was written 23 times across 10 workspaces, and four private `record()` helpers did the same narrowing in parallel.
- **Right:** `31ad15eec` names each 128 KiB bound once in the contract that owns it, and `b1e71d4a7` reads records through the shared `asRecord`.

Text a person reads has the same kind of owner: the ADE's catalog for the interface, and `packages/message-catalog` for what the core and the CLI show ([ADR-1027](../../decisions/foundation/1027-keep-the-core-and-cli-wording-in-one-message-catalog.md)). Code passes an ID and values, and never joins a sentence from parts.

## Review questions

- Does a list, pattern, or branch in the change grow by one entry for the failure that prompted it? If so, name the class and remove its cause.
- Does a guard match a command, program name, or spelling? If so, move it to the state or effect it protects.
- Does the change re-implement how another system reads input? If so, call that system.
- What does the code do with input it does not recognize? It must not pass silently.
- Does a literal repeat a value another module defines, or name one particular instance? If so, import it from its owner or remove the special case.
