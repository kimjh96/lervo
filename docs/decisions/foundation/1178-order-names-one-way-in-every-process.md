# ADR-1178: Order names one way in every process

Status: `accepted`
Decision date: 2026-12-31
Amends: [ADR-1163](../knowledge/maintenance/preparation/1163-follow-the-changes-of-a-kept-scan-in-an-inspection.md) (its one order of names now holds for every package and script, not only for a scan)
Amends: [ADR-0835](../knowledge/maintenance/preparation/0835-walk-a-querys-repository-concurrently-in-recorded-order.md) (the walk compares names with a named collation, not the process's)
Related: [ADR-0892](0892-run-a-time-limited-process-through-one-owner.md), the same shape: one package owns a call that a lint rule keeps out of the rest
Work record: `pli_649055575244135db4b9fd89`

## Context

`left.localeCompare(right)` without a locale, and `new Intl.Collator()`, order by the locale of the process. A terminal has the language of the person who opened it, and the resident has none set, which gives the English order. So two processes of one Mac put the same names in two orders, and what they hash, store, or generate from that order differs though nothing changed. Korean puts "가" before "a", Czech puts "ch" after "h", and Danish puts "aa" after "z", so a name in ASCII is enough. `toLocaleLowerCase()` and `toLocaleUpperCase()` follow the locale in the same way.

ADR-1163 ended this for a scan and left the rest. The same repository, planned and applied by the code before this decision in nine locales, showed what was left:

| Locale                                                       | Differs from the English process                                          |
| ------------------------------------------------------------ | ------------------------------------------------------------------------- |
| Danish                                                       | The plan's ID, the order of its operations, and the stored `current.json` |
| Danish, Korean, Czech, Welsh, Albanian, Estonian, Lithuanian | The order of the agent artifacts that the plan lists                      |
| Hungarian                                                    | Nothing                                                                   |

## Decision

1. **`@lervo/name-order-contract` owns the order of names.** `inOneOrder` compares by the English collation and then by code units, so only equal strings are tied. `isSameName` says whether a person reads two names as one: the letter case makes no difference, an accent does. It is a contract package without a dependency: what other contracts hash is made from this order, and they depend on contracts alone (`scripts/quality/check-package-boundaries.mjs`).
2. **Everything but a screen uses it.** 335 comparisons in packages, the CLI, the node runtime, and scripts moved to `inOneOrder`, five name checks to `isSameName`, and nine letter case calls to the plain methods. `@lervo/session-host-contract`, which the ADE loads and which has no runtime dependency, compares its ISO times by code units, which gives the same order. A call that names its locale may stay.
3. **A screen follows the language of its reader.** `apps/ade` and `packages/ui` keep the locale's order, because nothing is hashed, stored, or generated from it.
4. **A lint rule refuses the rest.** `scripts/quality/lib/eslint-one-order-rule.mjs` refuses an order or a letter case that names no locale in the source of every other package and app and in scripts.
5. **The package is JavaScript with declarations and has no build.** Scripts import its public entry by path, because some of them run in CI where nothing is installed or built. One definition therefore serves both.

No event, failure code, or stored field is added.

## Alternatives

- **Put the locale in the key of what is stored.** Each language would then keep its own answer and make it again whenever the other one ran.
- **Set the locale when a process starts.** Every entrypoint, worker, hook, and script would have to do so, and one that forgot would differ silently. Node also reads it before any of our code runs.
- **Order by code units.** This is as stable, and ADR-0842 does it for units. Used everywhere, it would change the order of every generated document and every hash made from one, also for the processes that already agree.
- **A copy of the function for scripts, held equal by a test.** The policy would then stand in two places.

## Limits

- A process that ran in another locale, in a repository whose names that locale orders differently, makes its hashes and generated files once more after the upgrade. One that ran in English or without a locale makes the same ones as before.
- The collation comes from the Unicode data of Node. Whether two versions of Node order some name differently was not checked.
- The rule reads calls by their usual spelling. A `localeCompare` that is handed over as a value or named in brackets, a collator taken from a stored `Intl`, and a locale that is `undefined` through a variable are not seen. A review of the present sources found none of them.
- The rule is about order. It does not see text that is formatted in the locale of the process, such as `toLocaleString`, `toLocaleDateString`, or `Intl.DateTimeFormat`.
- Nothing was measured in an installed release.

## Verification

- `scripts/distribution/test/one-order-in-every-locale.test.mjs` starts four processes, in English, Korean, Czech, and Danish. Each plans the same repository and applies the plan, and every file, its bytes, and the plan must be the same. The generated names must include some that Danish puts elsewhere, or the test fails. It also fails on the code before this decision, with `inOneOrder` following the process again, and with only the order of the plan's operations or only that of the agent artifacts put back.
- `packages/name-order-contract/test/one-order.test.ts` covers the order, its ties, and the names read as one.
- `scripts/quality/test/eslint-one-order-rule.test.mjs` covers what the rule refuses and where it applies.
