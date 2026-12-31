# Lervo ADE design system

Status: `active`
As of: 2026-11-23

## Purpose

On 2026-11-23 the owner asked for a well-built design system. It must keep the ADE consistent and its components reusable and extensible, so that maintenance stays flexible. Documentation and an introduction site are planned, and both build on it. The owner set the scope as everything a design system holds: tokens, typography, and every other design element, with guidance on when and how to use each, and a design language grounded in what Lervo sets out to do. The items the owner named are examples, not the limit.

This plan lists what the system must contain and when it is complete. Its output is the ADE design system specification. The [visual language](../../specifications/execution/product-surfaces/ade-visual-language.md) and the [motion principles](../../specifications/execution/product-surfaces/ade-motion.md) become two of its foundation chapters.

## Design language

The design language comes from Lervo's [purpose](../../product/vision.md): repository work that is durable, inspectable, and portable, done locally, with evidence for what happened. Each principle below states what it means for layout, color, type, copy, and motion. The specification refines the principles with the owner, using demos as the motion principles did.

- **Calm by default.** Nothing moves or calls for attention unless work changes. Restrained glass, two status colors, and still screens keep attention on the work.
- **Evidence before claims.** The interface shows what Lervo verified and what it did not. The evidence states `selected`, `loaded`, `injected`, `referenced`, and `used` stay visually distinct, and missing telemetry reads as unknown, never as zero ([evidence language](../../product/vision/execution/evidence-language.md)).
- **Codes, then words.** A failure shows its stable code with a plain explanation and the next step. The interface never replaces a failure with its own state.
- **The repository is the source.** Lervo-managed and user-owned content look different wherever both appear.
- **Act, then report, with undo.** Consequential effects are reversible and reported after the fact (AGENTS.md invariant 10). The system has an undo-and-notice pattern instead of approval dialogs.
- **Provider neutral.** Capabilities shape the interface; no provider's branding leads it.
- **Local first, ready for more hosts.** A host's identity shows once more than one host takes part.
- **Essentials only.** Each element earns its place; a second way to do the same thing does not ship.

## Foundations

| Foundation             | What the specification defines                                                                                                                                                                                                    |
| ---------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Tokens                 | Tiers from primitives to semantic and component tokens, naming, modes (light, dark, increased contrast, reduced transparency), the DTCG source, and generated outputs for CSS, TypeScript, and the site                           |
| Color                  | Primitive palettes, semantic roles (surfaces, text, borders, accent, status, diff, evidence states), contrast rules with measurements, and the glass material on each platform                                                    |
| Typography             | Families and licenses, the scale, roles and when to use each, weights, line length, tabular numerals, truncation and wrapping, other scripts and their fallbacks, and Markdown typography (headings, lists, code, tables, quotes) |
| Space and layout       | The spacing scale, content widths, columns, breakpoints and collapse, density, window chrome and safe areas, and stacking layers                                                                                                  |
| Shape                  | Radii and the concentric rule for nested corners, borders, strokes, and dividers                                                                                                                                                  |
| Elevation and material | Shadows, glass levels, overlays, and scrims, with opaque fallbacks                                                                                                                                                                |
| Motion                 | The existing motion principles, tokens, and pattern catalog                                                                                                                                                                       |
| Iconography            | The grid, stroke, sizes, the icon inventory, and when an icon needs a visible label                                                                                                                                               |
| Brand                  | The logo, the app icon, the name "Lervo" and its usage, and a wordmark for the site                                                                                                                                               |
| Imagery                | Illustration for empty states and the site, if any, and when imagery is not used                                                                                                                                                  |
| Data display           | Numbers, dates, durations, relative times, file paths, identifiers, diffs, code, and charts for evidence and telemetry                                                                                                            |

## Content

- **Voice and tone**, with examples for success, failure, waiting, and notices.
- **Terminology**: one glossary for workspace, workstream, session, evidence, verification, and the other Lervo concepts the interface shows, shared with the documentation.
- **Status words** and their colors, failure messages (code, explanation, next step), empty and loading copy, notifications, and shortcut labels.
- **Localization**: ICU messages, no concatenation, text expansion, logical properties, and right-to-left readiness.
- **Accessible names** for controls, regions, and live updates.

## Components

Each component has a purpose, when to use it and when not to, anatomy, variants, sizes, states (rest, hover, pressed, focus, disabled, loading, error), keyboard and screen-reader behavior, motion, content rules, the tokens it reads, examples, and dos and don'ts.

- **Existing components**, which move onto the specification:
  - the pane header, status dot, and working line;
  - the conversation list and the reply card;
  - the instruction card and the workspace list rows;
  - the floating "Jump to latest" control.
- **Components features now style on their own**, which become shared:
  - buttons (primary, secondary, quiet, icon) and the segmented control;
  - the select chip, the text input card, and the keyboard shortcut label;
  - the inline notice and the list row.
- **Components the roadmap needs next**:
  - tooltips, menus, and the command palette;
  - disclosure, badges for evidence states, and progress;
  - the undo notice, the diff view, code blocks, and the Markdown renderer (S1.6c);
  - empty states.
- **API rules**:
  - composition over long prop lists, and variants as named values;
  - no feature-specific props, and headless primitives underneath;
  - stable part names, so themes and the site can style a component without forking it.

## Patterns

- **Status**: working, needs you, done, and failed, for workspaces and sessions, never by color alone.
- **Evidence and verification**: states that are never promoted, sources and hashes, and unknown shown as unknown.
- **Failures**: inline or global placement, codes with explanations, and recovery actions.
- **Undo and after-the-fact notices** for consequential effects.
- **Waiting**: launching, empty, loading, streaming, reconnecting, and session host unavailable.
- **Navigation and selection**: the workspace list, the start screen, switching, and what stays still.
- **Keyboard**: a shortcut registry, focus order, and the command palette.
- **Input**: drafts, validation, and sending.
- **Notifications**: desktop or in-app.
- **Later surfaces**: settings, first run, and more than one host.

## Accessibility and platforms

- **Accessibility** targets WCAG 2.2 AA:
  - contrast of 4.5:1 for text and 3:1 for graphics and focus indicators;
  - visible focus, and targets of at least 24 px;
  - complete keyboard operation, with roles and live regions for screen readers;
  - reduced motion, reduced transparency, increased contrast, and text scaling.
- **Platforms**:
  - the native material and window controls on macOS, Mica or Acrylic on Windows, and opaque surfaces on Linux and WSL;
  - native conventions for modifiers, scroll bars, and menus;
  - the same behavior and contrast on every host.

## Governance and tooling

- **One source.**
  - The DTCG token file stays canonical, and the generators add an output the site can read.
  - An ADR decides whether tokens and components move into a workspace package that the ADE and the site share, and updates the import-boundary rules to match.
- **A component catalog** outside the app bundle renders every component and pattern in every variant, state, and mode. It is the review surface for the owner and the source of the site's live examples.
- **Contribution.**
  - A new component, variant, or token starts with its usage reasoning and joins the catalog with a demo before it ships.
  - Deprecation and versioning rules keep the site and the ADE in step.
- **Quality gates.**
  - A stylesheet check, like the motion check, rejects literal colors, sizes, radii, and type in components.
  - Accessibility checks run in headless WebKit.
  - Visual comparisons of the catalog run in headless WebKit locally. CI runs them only when ADE paths change, to keep Actions spend low.
  - A test renders every catalog entry.
- **Naming parity.** Design files, tokens, and code use the same names.

## Order

Each step lands as its own pull request:

1. The design language and the foundations: write them, then audit the current interface against them.
2. Token tiers and the literal-value check.
3. Shared components and the catalog, with features moved onto them.
4. Patterns, content, and the accessibility pass.
5. Governance, the packaging ADR, and the outputs the site needs.

## Audit on 2026-11-23

Step 3 made every repeated control a shared component: the input cards, the icon button, the select chip, the segmented control, the shortcut label, the inline failures, the list rows, and the floating "Jump to latest" control. Features compose them and add only placement. The catalog, now in `packages/catalog/`, shows them with the foundations, and in WebKit the app's screens match step 2 pixel for pixel.

Step 2 resolved every item marked step 2 below: the palette tier and the semantic size, state, focus, weight, and layout tokens exist, every literal value moved to a token, icon sizes are token names, and `scripts/check-literals.mjs` keeps it so. `type.title` stays reserved for dialogs and sections.

Step 1 wrote the design language and the foundations in the [ADE design system specification](../../specifications/execution/product-surfaces/ade-design-system.md) and measured the interface against them. Each divergence names the step that resolves it.

- **Literal values** (step 2):
  - two 34 px send buttons and a 28 px select chip;
  - a 24 px segment height, 6 and 7 px status dots, and a 6 px working dot;
  - a disabled opacity of 0.45 in two places;
  - focus-ring offsets of 2, 1, and −2 px;
  - the start column's 640 px width, the user bubble's 80% width, and the display question's −0.01 em letter spacing;
  - font weights written as numbers;
  - icon sizes passed as numbers.
- **Missing tiers** (step 2): the token file has semantic tokens only. The palette, the size scale, opacity, weights, focus rings, icon sizes, and stacking layers have no tokens yet.
- **Copies instead of components** (step 3):
  - the start screen's submit button and the reply card's send button share one style in two stylesheets;
  - the instruction card and the reply card are two input cards;
  - the mode switch is the only segmented control and styles itself;
  - the workspace list row, the select chip, the shortcut label, and the inline failures of four features have no shared component.
- **Unused or unclear roles** (step 2): `type.title` has no consumer yet. `type.note` also sets the user bubble's line height, which the specification records.
- **Content** (step 4): there is no glossary yet, and empty states have no pattern; the workspace list shows nothing when there are no workspaces.

## Progress

- **Step 4**, on 2026-11-23, did the following:
  - wrote the [patterns and content chapter](../../specifications/execution/product-surfaces/ade-design-patterns.md);
  - checked accessibility in headless WebKit;
  - closed three gaps: increased contrast, window zoom, and a workspace list that hid in narrow windows.

  The evidence and undo patterns wait for the features that need them.

- **Step 5**, on 2026-11-23, did the following:
  - [ADR-0616](../../decisions/execution/applications/0616-keep-the-design-system-in-the-ade-until-the-site-reads-it.md) keeps the design system in the ADE until the site reads it;
  - it names what the site's first pull request extracts: the token file and its generators into `@lervo/design-tokens`, with a site output, and components only if the site renders them;
  - accessibility checks and catalog comparisons run locally on every design change and join CI only after a miss.

  What remains of this plan is the owner's review of the catalog, and the evidence and undo patterns with their features.

- **Step 5, packaging**, on 2026-12-06: the owner approved moving the design system into packages before the site (pli_e7be5a9b). [ADR-0742](../../decisions/execution/applications/0742-move-the-ade-design-system-into-design-tokens-and-ui-packages.md) supersedes ADR-0616. It moves the tokens into `@lervo/design-tokens` and the components into `@lervo/ui`, with one folder and `index.ts` per component and one barrel per package. ESLint rejects deep imports and flat files, and an ADE check rejects stylesheet and HTML paths into the packages. The convention document comes first, and each check that names a file learns to fail when the file is missing. The status line above the reply card (pli_ecba4eb6) lands before the move, and the floating-surface audit's fixes (pli_54e83857) after it. The ADE's checks and real-app shots must not change.

- **Catalog package**, on 2026-12-07 (pli_c3df1512): [ADR-0760](../../decisions/execution/applications/0760-move-the-design-system-catalog-into-its-own-package.md) amends ADR-0742 and moves the catalog into `@lervo/catalog`, which depends on `@lervo/ui` and `@lervo/design-tokens` only and exports its `entries` for the site. The ADE imports nothing of it. Its coverage test, its accessibility pass, and a new comparison script, which fails on a section that differs from another revision's, move with it. It merges after the v0.93.0 tag, and the comparison with the catalog built before the move shows every section unchanged.

- **Composition audit**, on 2026-12-07 (pli_a33bc9da): the screens still drew their own controls and shapes, so the [specification](../../specifications/execution/product-surfaces/ade-design-system.md#components) now says that screens compose and components style. Eren moves the hand-made controls onto `@lervo/ui` behind an ESLint rule (pli_e4256ddc) and then limits feature stylesheets to placement behind a stylesheet check (pli_64510cdc). The catalog was shot in every variant, light and dark, and each variant's first live control at rest, under the pointer, under keyboard focus, and pressed. Two gaps showed. No control has a pressed state, because nothing in `@lervo/ui` styles `:active`. The icon button, the floating button, and the segmented control's unchosen segments have no hover. The screens lack these components, in the order they remove hand-made code:
  1. a text field, boxed in a sheet, with a multiline form (`AddProjectSheet`, `HireSheet`, `RoleFields`, the question card's "Other"), and the primary button the sheets now draw from their own styles (`AddProjectSheet`, `RoleSheet`, `HireSheet`);
  2. the text field's inline form, which renames in place (`RenameField`, `AgentProfile`, and `TitleField`, since removed), and a text action, a link-like action inside a line (seven conversation and notice views);
  3. a chip that opens something (`ParticipantsChip`, `ConversationTitle`, `QuestionCard`, `QuestionLine`), a tooltip (`UnsentMention`, `BackedMention`), tabs (`QuestionCard`), and a select field with a visible label (`RoleFields`);
  4. a choice card (`FirstRunWelcome`), an image thumbnail button shared with the attachment tray (`MessageImages`), and a pressable mark that opens a popover (`OriginMarker`, `ProfileMark`).

  On 2026-12-07 the first step landed (pli_e4256ddc). `TextField` draws the sheets' fields, the role's description, and the question card's "Other", and the text action, the line button, and the chip landed with it. Every one of them shows a press; a line button that fills its row leaves the press to the surface that holds it, such as a notice's tint or the footer's line, so the press never sits tight on its words. The field takes a hover fill step rather than an edge step, so it stays a surface. `lervo-design-system/no-raw-control` now fails a raw control in a feature view. `eslint.config.js` still turns it off for 16 files, each named with the component it waits for: the inline rename field (`AgentProfile`, `RenameField`, `TitleField`), the select field (`RoleFields`), the pressable mark (`ProfileMark`, `OriginMarker`), the inline mention that opens a popover (`BackedMention`, `UnsentMention`), the image thumbnail (`MessageImages`), the question's option rows (`QuestionOptions`), the disclosure row (`StatusLine`, `ToolLine`, pli_a62f7f35), the location picker (`AddProjectSheet`), the choice card (`FirstRunWelcome`), the chip that opens something (`ConversationTitle`), and the fold mark inside a row's button (`Fold`), which the rule counts since it counts a pointer press without a tab stop. Each later step removes its files from that list.

  On 2026-12-08 the second step's field landed with the text field mockup (ade-text-field, pli_4c1ea71f). A field marks focus the keyboard moved with `data-keyboard-focus` until its first key, because a text field matches `:focus-visible` on every press: a press shows only the fill and the caret. `NameField` in `@lervo/ui` renames in place for a conversation's title, an agent's name, and a project's, so `TitleField` is gone and `RenameField` left the pending list. The question card's "Other" is now an option's line: the same padding, height, and fills, its words at the labels' edge, and the keyboard's ring around the whole line. `AgentProfile` and `ConversationTitle` stay on the list for the name pressed to rename it, and the list now holds 14 files.

  Later on 2026-12-08 that name landed as `EditableName` in `@lervo/ui` (pli_9cbe932b). It takes the type of what holds it, shows the field's quiet fill under the pointer, steps it on a press, and draws the keyboard's ring inside the fill, so the title and the profile no longer style a raw button of their own. `AgentProfile` and `ConversationTitle` left the pending list, which now holds 12 files.

  The third step followed on 2026-12-08 (pli_708347bc) with four components in `@lervo/ui`. `Mention` is the @Name pill in running text, backed or unsent. Its press lifts the deeper tint by the pressed step, since the primary text color's step brought the failed color to 3.9:1 in light mode. `LineIconButton` is the quiet round icon at the end of a meta line that opens where a message came from. `MarkButton` is a mark pressed to change its image, which a press darkens as it does a photo. `FoldMark` is a row's fold for the pointer, whose target shows the press. `BackedMention`, `UnsentMention`, `OriginMarker`, `ProfileMark`, and `Fold` left the pending list, which now holds 7 files.

  The fourth step followed on 2026-12-09 (pli_c3a4496f) with `ImageButton` in `@lervo/ui`, the one image that opens at full size. A message's images and the input card tray's thumbnails both draw it, so both now brighten under the pointer and darken a step held down; before, the message's image had no press and the tray's thumbnail no hover. A tray thumbnail still being prepared dims through it, so the controls check no longer lists the tray as an exception. `MessageImages` left the pending list, which now holds 6 files.

  The fifth step followed on 2026-12-09 (pli_af934f19) with `OptionList` and `ChoiceCard` in `@lervo/ui`. A question's options and the first run's ways to add a project now draw them, and both fill a line under the pointer and keep that fill while held. The radio ring the surface check allows as a glyph moved with the list. `QuestionOptions` and `FirstRunWelcome` left the pending list, which now holds 4 files.

  On 2026-12-09 the sheets' choices moved (pli_d7dff531). `SelectField` draws the hire sheet's role, and `ChooserField` draws where a new project goes. Both take the boxed text field's height, corner, fill, edge, hover step, and inner focus ring. The sheet's own `.input` class and the project sheet's `.where` style are gone. A chooser's icon and arrow keep their size while a long folder name is cut. `RoleFields` and `AddProjectSheet` left the pending list, which now holds only the disclosure row's `StatusLine` and `ToolLine` (pli_87b5af03).

  On 2026-12-09 Mira reversed every press step (pli_f72d03f2): the color transition faded it in, so a press read as a flicker. A held control now keeps its hover look, the mention, the mark button, the fold, and the image button included; `opacity.tint.pressed`, `filter.imagePressed`, and `scripts/check-pressed.mjs` are gone, and `scripts/check-controls.mjs` rejects any `:active` rule.

  On 2026-12-26 the status line and the question line moved (pli_57ced0ff) with three components in `@lervo/ui`: `LineCover` is the press over a line whose parts keep their places, `MetaLine` with `MetaWords` is the meta type and its two tones, and `PopoverScroll` holds the lists that scroll inside a popover's glass. The question line's dot is now `StatusDot`, which takes no label beside words that say the same. The question line has no stylesheet left, and the status line's sets placement only. `StatusLine` left the pending list, which now holds only `ToolLine` (pli_87b5af03).

  On 2026-12-29 words got a component of their own (pli_c983926d). `Text` in `@lervo/ui` sets a type role and a text color, and replaces `MetaLine` and `MetaWords`, which did the same for one type. The agent's profile, the sidebar's agent list, and the window's frame were the first to leave their look to components: the profile's sections no longer borrow its stylesheet. The sidebar's divider breaks craft rule 2 and goes once the sidebar and a conversation take different fills in light mode (work pli_e42ba69ce8a53c37fa1ae4c7); today they share one, and without the line they read as one surface. On `origin/main` at `699a2d470`, 34 of the 49 stylesheets under `apps/ade/src/` set a type, a color, a fill, or a corner. The rest move the same way, feature by feature (work pli_f3d4bd7bc29259c76791f9a2), and the stylesheet check (work pli_183e97e80a9d20a3723ecb79, in place of pli_64510cdc) then holds them.

  The disclosure row (`FailureLine`, `Notice`, `NoticeLine`, `StatusLine`) is already in progress as its own work (pli_a62f7f35). Its first step, on 2026-12-07, is `DisclosureCaret`: the seven views that turned their own caret over `change` now take it from `@lervo/ui`, where it turns on its space's clock, and the motion check fails a view stylesheet that turns its own transform. Every line that opens in place inside the conversation's list (a tool line, an unknown notice, and an unsure message) already counts toward that hold. The row itself, which holds the line, its details, and one toggle count for the hold as one component, is pli_87b5af03. `Disclosure` (pli_eea2a672, 2026-12-31) now owns the line's caret, its details' space, and their fade in all seven views that open in place. It starts once #1410 merges, since its line is that pull request's `LineButton`.

  At `20e282f6c`, the `.tsx` files under `apps/ade/src/features/` drew 35 buttons in 21 files, 7 inputs, a text area, and a select of their own, counted as opening tags. Of the 39 stylesheets there, 37 set shape, counted as declarations by property name with comments removed: 133 paddings (`padding` and its longhands), 83 backgrounds (`background` and `background-color`), 53 corners (`border-radius` and each corner's radius), 198 type settings (`font` and its longhands, `line-height`, and `letter-spacing`), and 138 colors (`color`). The stylesheet check starts from these numbers. These commands, run from the repository root, print them:

  ```sh
  rev=20e282f6c
  shape='(padding(-[a-z-]+)?|background(-color)?|border(-[a-z]+-[a-z]+)?-radius|font(-[a-z-]+)?|line-height|letter-spacing|color)[[:space:]]*:'
  git grep -ohE '<(button|input|textarea|select)([[:space:]>/]|$)' $rev -- 'apps/ade/src/features/*.tsx' | tr -d '<>/ ' | sort | uniq -c
  git grep -lE '<button([[:space:]>/]|$)' $rev -- 'apps/ade/src/features/*.tsx' | wc -l
  git ls-tree -r --name-only $rev apps/ade/src/features | grep -c '\.css$'
  for f in $(git ls-tree -r --name-only $rev apps/ade/src/features | grep '\.css$'); do
    git show "$rev:$f" | perl -0777 -pe 's{/\*.*?\*/}{}gs' | grep -qE "(^|[^a-z-])$shape" && echo "$f"
  done | wc -l
  git grep -h '' $rev -- 'apps/ade/src/features/*.css' | perl -0777 -pe 's{/\*.*?\*/}{}gs' \
    | grep -oE "(^|[^a-z-])$shape" | sed -E 's/^[^a-z]//; s/[[:space:]]*:$//' \
    | sed -E 's/^padding.*/padding/; s/^background.*/background/; s/.*-radius$/corner/; s/^(font.*|line-height|letter-spacing)$/type/' \
    | sort | uniq -c
  ```

## Completion

The design system is complete when:

- the specification covers every section of this plan;
- every ADE screen is composed of catalog components;
- no design value outside the token file appears in a component, and the check enforces it;
- the catalog covers every component and pattern, and its accessibility and visual checks pass;
- the owner has reviewed the catalog.
