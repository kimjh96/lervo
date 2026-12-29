<!-- Follow writing_en-human in packages/core/src/writing-contract.ts and the repository contract in docs/foundation/pull-request-contract.md. GitHub renders the title separately, so start at H2. -->

## Summary

<!-- State what changed and why. Lead with the user or repository outcome. -->

## Scope and authority

<!-- List what is in scope, intentionally out of scope, and any external writes performed. -->

## Contract and architecture

<!-- Name the touched responsibility and dependency boundary. Note structural splits or a bounded follow-up. -->

## Release impact

<!-- Link the release intent or give the exact exemption. A release PR never grants npm publication authority. -->

## Verification

<!--
List exact commands and results. Do not claim unobserved checks.
For changed source, run "node scripts/quality/untried-parts.mjs" and give the parts tried, left, and
not tried, with the reason for each part left.
For each changed sentence that states without an exception what happens, what does not happen, or
what stays the same, or that gives a number, name the case that would make it false and how you
looked for it.
-->

## ADE review

<!--
Required when the pull request changes a file under apps/ade/src, packages/ui, packages/design-tokens,
or packages/catalog other than a test. Otherwise, replace the items with "N/A: <reason>". Answer each item as
docs/specifications/execution/product-surfaces/ade-review-checklist.md says: check it and write what
you observed after "Evidence:", or leave it unchecked and write "N/A: <reason>" instead, or
"Blocked: <reason>, <what you checked instead>, <the plan item that holds the check>". The ADE
review workflow fails when an item is unanswered.
-->

- [ ] A1 Real window (craft 17). Evidence:
- [ ] A2 Frames (craft 14, 17; motion 11, 13). Evidence:
- [ ] A3 Motion and changes (craft 13, 16, 22; motion 6–8, 10–12, "Pattern catalog"). Evidence:
- [ ] A4 Floating surfaces (craft 1, 3, 14; motion 13, "Overlays"; design system "Elevation and material"). Evidence:
- [ ] A5 System settings (craft 4; motion 9; design system "Accessibility"). Evidence:
- [ ] A6 Surfaces and controls (craft 2, 5, 6; design system "Typography", "Shape"). Evidence:
- [ ] A7 Tokens (craft 19; design system "Rules for values"). Evidence:
- [ ] A8 Layout (craft 23–29; design system "Accessibility"). Evidence:
- [ ] A9 Placement (craft 10–12, 15). Evidence:
- [ ] A10 Status and color (craft 20, 21; design system "Color"; patterns "Status"). Evidence:
- [ ] A11 Copy (craft 7–9; design system "Typography", "Codes, then words"). Evidence:
- [ ] A12 Keyboard and focus (design system "Shape", "Accessibility"; patterns "Keyboard", "Accessible names"; motion "Overlays"). Evidence:
- [ ] A13 Checks (craft 19; design system "Governance"; motion "Verification"). Evidence:
- [ ] A14 Specification, mockups, and owner (craft 18; motion 10; design system "Governance"). Evidence:

## Knowledge and documentation

<!-- Identify canonical docs, roadmap criteria, migration, lint, and workstream updates, or explain N/A. -->

## Risk and recovery

<!-- Describe material failure modes, rollback or replay behavior, and any remaining bounded risk. -->

## Checklist

<!--
The PR author must evaluate these items directly. Change an item to [x] only after its
supporting evidence has been observed. Leave an unmet item unchecked and explain the blocker
in the relevant section. For an inapplicable item, check it only after recording an exact
"N/A: <reason>" in the relevant section. Checkboxes are attestations, not substitutes for CI.
-->

- [ ] I read `AGENTS.md` and the relevant linked entrypoints before changing bytes.
- [ ] I reviewed every touched source against `docs/foundation/code-convention.md`.
- [ ] Repository-authored state is bounded; this change adds neither an append-only file nor a one-file-per-operation archive.
- [ ] Lervo-managed, generated, and user-owned bytes retain distinct owners.
- [ ] Affected documentation and roadmap completion criteria are current.
- [ ] Relevant tests and required Lervo migration/lint checks pass, and the pull request's Code quality run passed `pnpm quality:check`.
- [ ] No secret, mutable credential, or unsupported authority is included.

<!-- Preserve every section. Use "N/A: <reason>" instead of deleting a section or leaving it blank. -->
