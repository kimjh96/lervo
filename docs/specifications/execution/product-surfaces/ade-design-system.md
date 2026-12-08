# Lervo ADE design system

Status: `proposed`
As of: 2026-12-04

This specification is the entry to the design system of the Lervo ADE: its design language, its foundations, and how each is used. The ADE builds on it today. The planned documentation and introduction site build on it next. The token file, `packages/design-tokens/tokens.json`, is canonical for values. This specification is canonical for what each value means and when to use it. The [visual language](ade-visual-language.md) and the [motion principles](ade-motion.md) are its color, type, and motion chapters. The [design system plan](../../../roadmap/ade/design-system.md) orders the work that completes it.

## Design language

Lervo makes AI-assisted repository work durable, inspectable, and portable, done locally, with evidence for what happened ([product vision](../../../product/vision.md)). The interface exists to let a person direct that work and trust what they see. Each principle below states what it asks of every screen.

### Calm by default

Attention belongs to the work, not to the interface.

- Nothing moves, glows, or changes color unless work changed. Only work in progress loops: the working status, and a wait once it shows ([motion principles](ade-motion.md), 4).
- Two colors carry status: working and needs-you. Finished work has no color, and failure uses its own color only where it happened.
- Surfaces stay quiet: restrained glass, surfaces told apart by fill and light rather than drawn lines, and no decoration ([craft rules](ade-craft.md)).

### Evidence before claims

The interface shows what Lervo verified and what it did not, and never more.

- Evidence states (`selected`, `loaded`, `injected`, `referenced`, `used`) stay visually distinct and are never merged into one "used" ([evidence language](../../../product/vision/execution/evidence-language.md)).
- Unknown reads as unknown, never as zero or as success.
- Results name their count and their limit, such as "3 checks passed" or "1 file changed, not committed".

### Codes, then words

A failure is data first.

- Every failure shows its stable code beside a plain explanation and, when one exists, the next step.
- The interface never replaces a failure with a state of its own, such as an empty list for an unreachable core.

### The repository is the source

What Lervo manages and what the user owns look different wherever both appear.

- Content that comes from the repository, such as instructions and decisions, links to its source.
- Lervo-managed blocks are marked as Lervo's. User-owned content is shown as the user wrote it.

### Act, then report, with undo

Lervo does not wait for approval; it makes effects reversible and reports them (AGENTS.md invariant 10).

- Consequential effects show an after-the-fact notice with an undo action, never an approval dialog.
- Missing credentials are a notice that names what is missing. Work that does not need them continues.

### Provider neutral

The interface is Lervo's, whichever agent runs.

- Capabilities decide what the interface offers. Provider names appear as labels, never as branding, and no screen branches on a provider.

### Local first, ready for more hosts

- One host needs no host identity on screen. When a second host takes part, every workspace and session shows its host.

### Essentials only

- Each element earns its place by a task the person does. A second way to do the same thing does not ship.
- Defaults are decided by Lervo's model, not asked for on the start screen.

## Tokens

### Sources and outputs

The DTCG token file is the one source. `packages/design-tokens/scripts/build-tokens.mjs` resolves its aliases and generates the CSS custom properties, the motion durations, and the sizes script needs, such as icon sizes. The site will read another generated output from the same file. Components read only generated outputs, and a test fails when a committed output is stale.

### Tiers

| Tier      | Holds                                                                       | Named like                              | Who reads it                       |
| --------- | --------------------------------------------------------------------------- | --------------------------------------- | ---------------------------------- |
| Primitive | Raw values: the palette and the font families                               | `palette.blue.400`, `palette.mark.teal` | Semantic and component tokens only |
| Semantic  | Roles: what a value is for                                                  | `color.text.secondary`, `type.meta`     | Components and features            |
| Component | A value one component needs that no role describes, or one its states share | `button.primary.background.hover`       | That component only                |

- A component never reads a primitive. A feature never reads another component's tokens.
- A component token exists only when a semantic role does not describe the value. Most components need none.
- Modes, such as light and dark, live in the semantic tier through `dev.lervo.modes`. Primitives have one value.
- Increased contrast lives beside them through `dev.lervo.contrast`, a dark and a light value for the few tokens that change: the glass tint becomes opaque, secondary and tertiary text move a step toward primary, and borders strengthen. The build emits them under `prefers-contrast: more`.
- Reduced motion and reduced transparency live beside them through `dev.lervo.reducedMotion` and `dev.lervo.reducedTransparency`, one value for both modes. Under reduced motion, every duration that moves something becomes `0ms` and only `motion.duration.color` keeps its time. Under reduced transparency, the glass tint and the floating surface become `color.surface.opaque`, and both blurs drop to `0px`. A component therefore honors both settings by building its glass and its motion from these tokens, and never handles either setting itself.
- Every override of an OS setting is emitted at the specificity of the dark block, after it, so it holds in both modes. On 2026-12-04 the increased contrast and reduced transparency overrides were emitted on a bare `:root`, which lost to the OS dark block, so neither had any effect in dark mode.
- `apps/ade/scripts/check-settings.mjs` holds these settings to the tokens. In stylesheets, it rejects a component that handles reduced transparency itself, a backdrop blur that is neither the overlay glass nor a modal's backdrop blur, a surface that puts the backdrop's blur under its fill, a blurred fill that is not the floating surface, and a glass tint mixed at a literal strength. It also rejects any property other than a color property or opacity on `motion.duration.color`, pairing `transition-property` with `transition-duration` by position the way CSS does, whether a shorthand or longhands set them and whether one rule sets both or a state rule (`:hover`, `[data-shown]`, a hovered ancestor) overrides one list of the element's base rule. Two rules style the same element when their last compounds share a class and do not name different elements, so `.c.x` and `.c.y` combine, and an `:is()` or `:where()` holding one compound counts as part of its compound. A rule borrows a list it does not set from another rule on the same element, but when that rule sets the same list too, only where this rule's list wins by specificity (ids, then classes, attributes, and pseudo-classes, then elements, never counting what an attribute value spells), then by order; it rejects a transition or animation over a duration that reduced motion keeps, and a loop that its own selector does not stop under reduced motion. In script, it rejects a `setTimeout` whose delay is a moving duration read straight from the tokens, and an `animate()` call in a file that never asks for reduced motion. It cannot catch:
  - a translucent surface without a backdrop blur, which reduced transparency leaves translucent;
  - a delay that reaches `setTimeout` through a variable, or motion that script drives with `requestAnimationFrame` or style writes;
  - a loop stopped through an ancestor's selector, which it reports even though it is stopped;
  - a transition list that reaches an element from another file, or from a rule whose selector names none of the element's classes, such as a bare element selector beside a class rule;
  - an `:is()` or `:where()` that holds a list or a combinator, which it drops from the compound and counts as the sum of what it holds instead of its most specific item, and parentheses nested inside one, such as `:is(.a:not(.b))`;
  - whether WebKit draws the overrides, which only a render shows; the token tests check the selectors.
- Semantic colors alias the palette with DTCG references, such as `{palette.blue.600}`. A translucent layer, such as `color.surface.sidebar`, keeps its own value, because it is a composite over glass that no solid primitive describes. Primitives never reach the stylesheet, so a component cannot read one.
- The semantic tier also names sizes and states that recur: `size.control.*`, `size.dot.*`, `size.ring.*`, `size.icon.*`, `opacity.disabled`, `focus.ring.*`, `border.width.strong`, `font.weight.*`, and `motion.rise`.

### Naming

`<category>.<role>.<variant>.<state>`, with only the parts a token needs: `color.surface.selected`, `color.text.link`, `radius.md`, `motion.duration.enter`. Names describe purpose, never appearance: `color.status.needsYou`, not `color.amber`.

### Rules for values

- Every color, size, radius, font size, weight, line height, shadow, opacity, duration, easing, and scale in a component comes from a token.
- `scripts/check-literals.mjs` checks part of this, and the interface tests run it, as they run the motion check. In stylesheets it rejects literal lengths in `px`, `em`, `rem`, and viewport units other than 100, literal colors, a few unitless properties, a `color-mix` strength that is not a token (written `calc(var(--token) * 100%)`, or with tokens added or subtracted inside the parentheses), a `scale()`, `brightness()`, `saturate()`, `contrast()`, or `blur()` with a literal other than its neutral value, a percentage `border-radius`, and a unitless line height used as a length; in components, only a number passed as `size`. It does not yet see durations or numbers in script, gradient stops, or which token a value takes, such as a text color used as a fill, so a review checks those by hand ([craft rules](ade-craft.md), 19).
- `scripts/check-controls.mjs` rejects a disabled button or select that does not dim to `opacity.disabled` (or hide), or that still changes under the pointer; a few controls that show their state another way are listed in it with why. It does not judge a field a form disables while it submits.
- `scripts/check-pressed.mjs` rejects an element in `packages/ui` that answers the pointer (a pointer or zoom cursor, a `:hover` rule, or a `[data-active]` highlight on the element itself) without an `:active` rule on that element that paints `opacity.tint.pressed` into its `background`, or, on an image control, `filter.imagePressed` into its `filter`, directly or through a custom property the rule sets ([States](#states)). A brightness step darkens in dark mode too, so only the image controls listed in it with why, as `ImageButton` and `MarkButton`, may show a press that way. It also rejects each `:hover` or `[data-active]` rule that paints the element over its press: some `:active` rule must hold whenever that rule does and either outrank it in the cascade or paint the press through a filter the rule leaves alone. A state that every `:active` rule excludes with `:not()`, as a static row, cannot be pressed. The image viewer's backdrop, which closes the viewer on a press, and the text field, which a press focuses, are listed in it with why. It reads the design system's stylesheets, not a screen's, and does not judge how strong the step looks; the catalog's States foundation and a real-window check do.
- `scripts/check-controls.mjs` and `scripts/check-pressed.mjs` read each stylesheet as the motion check does, as CSS resolves it (`scripts/stylesheet-read.mjs`), so a nested `&:disabled`, `&:active`, or `&:hover` counts as written plainly; a stylesheet they cannot parse fails the check with its reason (pli_5cbcaa63).
- `scripts/check-truncation.mjs` rejects a path rendered as plain text, which would truncate at its end; a path goes through `packages/ui/src/MiddleTruncate/`. It sees a value named for a path (`path`, `hit.path`, `filePath`), not a path carried under another name, such as a tool's subject text.
- Allowed without a token: `0`, `1px` hairlines, `100%` and `0%`, `auto`, an opacity of `0` or `1` (hidden or shown, a state rather than a design value), `transparent`, `currentColor`, alpha-only mask colors, and the collapse breakpoint in a media query, which CSS cannot read from a custom property. Components pass sizes, such as an icon's, as token names, never as numbers.
- A new token states its role in its `$description` and joins this specification's usage tables.

## Color

Each role has one purpose. The [visual language](ade-visual-language.md) lists the values and their measured contrast.

| Role                    | Use it for                                                                                                                 | Do not use it for                                                                     |
| ----------------------- | -------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------- |
| `color.surface.*`       | The layers of the window, from the sidebar to floating controls, each named for its layer                                  | Emphasis or status                                                                    |
| `color.text.primary`    | Content the person reads to act: messages, titles, the instruction                                                         | Hints and labels                                                                      |
| `color.text.secondary`  | Supporting text: explanations, quiet rows, source labels                                                                   | Content a decision depends on                                                         |
| `color.text.tertiary`   | Labels, hints, timestamps, placeholders, identifiers beside a title                                                        | Anything the person must read to act                                                  |
| `color.text.link`       | Inline actions inside text, such as "View diff"                                                                            | Buttons or decoration                                                                 |
| `color.text.highlight`  | The band of light that sweeps across a wait's or the working line's words                                                  | Static emphasis                                                                       |
| `color.onAccent`        | Text and icons on the accent fill, such as the primary button's                                                            | Text on any other fill                                                                |
| `color.mark.*`          | A mark's background when it has no image, chosen from its owner's ID                                                       | Status, categories, or charts                                                         |
| `color.onMark`          | The first letter on a mark's background                                                                                    | Text on any other fill                                                                |
| `color.border.*`        | `subtle` for a card's faint inset edge and dividers, `default` where the window's own controls draw an outline             | Separating surfaces that fill and light can separate ([craft rules](ade-craft.md), 2) |
| `color.accent`          | The primary action, focus rings, selection, and the logo's last bar                                                        | Decoration, headings, or a second primary action                                      |
| `color.status.working`  | The working line and an agent's working ring                                                                               | Anything not in progress                                                              |
| `color.status.needsYou` | What waits for the person: the dot, an agent's ring, the question bar, and the places [craft rules](ade-craft.md) 21 lists | Warnings that need no action                                                          |
| `color.status.failed`   | A stage, request, session, or restart that failed, at the place it failed, the sidebar footer included                     | Destructive buttons or emphasis                                                       |
| `color.status.info`     | A Lervo notice that informs, where nothing was lost and nothing is asked: its icon and its faint tint                      | Links, actions, or anything pressable                                                 |
| `color.diff.*`          | Added and removed lines in diffs                                                                                           | Success or failure                                                                    |

- Color never carries meaning alone. Every status has a word or an accessible name beside it.
- Text tokens meet 4.5:1 and graphics meet 3:1 over every measured backdrop in both modes. A new color is measured before it lands.
- The accent is the only saturated color at rest. Status colors appear only while their status holds.

## States

A control shows three states of its fill: at rest, under the pointer, and held down. Under the pointer, a quiet control takes the hover fill of what it sits on, so its step follows that surface: in light mode the window's hover and selected surfaces are translucent white and lighten, and a filled surface's hover darkens; in dark mode every hover lightens. A control with its own fill steps toward `color.text.primary` under the pointer too. Held down, the step is always taken toward `color.text.primary`, so a press darkens in light mode and lightens in dark:

- Under the pointer, a quiet control takes the hover surface of what it sits on: `color.surface.hover` on the window, `color.surface.hoverFilled` on a filled surface. A secondary control steps from `color.surface.hoverFilled` to `color.surface.selectedFilled`. A control with its own fill, the accent or the floating glass, mixes `opacity.tint.hover` of `color.text.primary` into that fill: `color-mix(in srgb, var(--color-text-primary) calc(var(--opacity-tint-hover) * 100%), <fill>)`.
- Held down, any control mixes `opacity.tint.pressed` of `color.text.primary` into its fill under the pointer, the same way; a control with its own fill nests the two mixes. An image that opens on a press brightens to `filter.imageHover` under the pointer and darkens to `filter.imagePressed` held down instead, so the image stays the image. A mention's tint lifts by `opacity.tint.pressed` instead: its deeper tint is already the most that keeps its words at 4.5:1, and a step of `color.text.primary` brought the failed color to 3.9:1 in light mode, while a lighter tint only raises their contrast. A line button that fills its row draws nothing of its own, so the surface that holds it, such as a notice's tint or the footer's line, shows its hover and press. A text field takes no press tint: a press shows its fill and the caret, and only focus the keyboard moved draws the ring.
- A chosen segment or the current row presses from `color.surface.selected`, and a menu item presses from its highlight. A disabled control takes none of these ([Rules for values](#rules-for-values)).
- The fill is the text color, which stays opaque, so reduced transparency keeps every step.

The catalog's States foundation draws each kind of fill in the three states with the same tokens and mixes; the components themselves can be hovered and pressed in the catalog. `scripts/check-pressed.mjs` holds every control in `packages/ui` to the pressed step. Until 2026-12-07 no control in `packages/ui` had a pressed state, and the icon button, the floating button, and an unchosen segment had no hover either (mockup ade-component-catalog; pli_365575f7).

## Typography

Inter sets the interface and JetBrains Mono sets code and identifiers. Each role is a token with size, weight, and line height.

| Role           | Use it for                                                                                     | Do not use it for                   |
| -------------- | ---------------------------------------------------------------------------------------------- | ----------------------------------- |
| `type.display` | The one question of the start screen                                                           | More than one element per screen    |
| `type.title`   | Titles of dialogs, sheets, and sections in later surfaces                                      | Pane headers or conversation text   |
| `type.input`   | The instruction input                                                                          | Replies or other inputs             |
| `type.body`    | Conversation text from the person and the agent, replies, and pane header titles at weight 500 | Labels or metadata                  |
| `type.list`    | Rows of the workspace list                                                                     | Conversation text                   |
| `type.note`    | Explanations and inline errors on the start screen; its line height sets the user's bubbles    | Labels or metadata                  |
| `type.meta`    | Activity lines, tool lines, Lervo notices, inline failures, and detail beside a title          | Content the person must read to act |
| `type.caption` | Repository labels, hints, shortcut labels, and segmented controls                              | Body text                           |
| `type.mono`    | Code, branch names, paths, and identifiers                                                     | Prose                               |

- **Weights.** Weight marks a name or a title, never emphasis inside text. Every weight is a `font.weight.*` token, and no use outside these lists:
  - `regular`, 400: all other text.
  - `medium`, 500: the display question, pane titles, a sheet's field labels, the switcher's project name, names inside a line (a mention, an agent's name in the working line's groups), and Markdown headings below the first level and table headers.
  - `semibold`, 600: `type.title`, a profile's name, the first run's choice titles, the name that heads a line or a block (the speaker, the Lervo source label, a tool's name, a turn summary's heading, a work popover's names), a mark's letter, a file chip's type badge, and Markdown first-level headings.
- **Line length.** Conversation text stays within `layout.contentMaxWidth`, about 75 characters at `type.body`.
- **Numerals.** Counts, times, and durations use tabular numerals, so values do not shift as they change.
- **Truncation.** Titles and labels truncate at the end with an ellipsis. Paths and identifiers truncate in the middle. Text from the person or the agent never truncates. Where a place shows such text in brief, such as the line about a message nobody can tell the agent got, it folds instead: closed, it shows the text's first two lines, the second fading out at its end without an ellipsis, and a caret opens all of it. A text the core gives only the start of, as the work records' line does ([work records](../../knowledge/work-records.md), "Messages during the move"), shows whole once the core's `message.read` reads it; without `message.read`, the start shows as the core cut it, and the interface cuts nothing more.
- **Other scripts.** Text in other scripts falls back to the platform's fonts, as the visual language lists. Line heights hold for them.
- **Markdown.** Agent messages and questions render Markdown (S1.6c): headings in `type.body` at `font.weight.semibold` for the first level and `font.weight.medium` below, code blocks in `type.mono` and inline code in the mono face at `type.meta` on `color.surface.code`, quotes in `color.text.secondary` behind a `border.width.strong` bar, and tables at `type.meta`. It adds no sizes of its own. Raw HTML shows as text, and links show in `color.text.link` without navigating the window. The person's own messages stay as they typed them.

## Space and layout

| Step                  | Use it for                                                                                        |
| --------------------- | ------------------------------------------------------------------------------------------------- |
| `space.2`–`space.6`   | Inside controls: between an icon and its label, segment padding; between the signs at a row's end |
| `space.8`–`space.16`  | Between related elements: rows, a label and its field, card padding                               |
| `space.20`–`space.36` | Between groups and sections, and side margins of the content column                               |
| `space.48`            | Screen margins and the start screen's breathing room                                              |

- **Columns.** The workspace list is `layout.sidebarWidth`; the content column is at most `layout.contentMaxWidth` and keeps `space.32` from the window's edges.
- **Header.** Every pane header is `layout.headerHeight`, and the macOS window controls sit in the sidebar's header strip.
- **Narrow windows.** Below the 760 px breakpoint, which a zoomed window reaches, the workspace list narrows to `layout.sidebarMinWidth` instead of hiding, so navigation never disappears.
- **Overlay gaps.** A menu, a popover, or a list hangs `space.4` from its control and stays `space.8` inside the window's edges ([craft rules](ade-craft.md), 10).
- **Scroll edges.** Every scrolling list, the sidebar's and every menu's, fades its rows over `size.scrollEdge` (24 px) at an edge that hides rows, and over no other length. The menu mockup's 28 px gave way to the sidebar's 24 px (Yuna, on the owner's design delegation, 2026-12-04). `apps/ade/scripts/check-literals.mjs` rejects any other fade length.
- **A menu stays in the window.** A menu hangs `space.4` below the control that opened it, its leading edge at the control's, moved inward when it would cross the window's side. Its height is capped at the window's edge minus `space.8`, and its rows scroll inside it; the menu itself never scrolls the window and is never cut by it. It opens above the control instead only when fewer than three rows fit below and more fit above; then it hangs `space.4` above the control, capped the same way at the top. The edge that hides more rows fades its rows over `size.scrollEdge`, as the sidebar's list does (a mask on the rows, not on the menu's border or shadow; Mira, 2026-12-04), and an edge with nothing beyond it is sharp. Moving with Up and Down scrolls the active row into view with half a row to spare, so the next row shows under the fade; Home and End go to the first and last rows. The scroll bar is the system's overlay bar, so it takes no width. The menu keeps `space.4` on its sides, outside the rows, so their corners stay concentric with it; above and below, the rows hold `space.4` inside their scrolling region, so they scroll to the menu's edge ([craft rules](ade-craft.md), 29). This applies to every menu built on `PopoverMenu` (`packages/ui/src/placement/menu-place.ts`): the sidebar's hire and project menus, the participants chip, and the @ suggestions, which hang above the caret and follow the same cap and fades. A menu whose items fall into groups shows a caption over each group, such as the hire menu's "On the team" and "Other roles"; the captions scroll with the rows. `apps/ade/scripts/check-focus.mjs` rejects a menu or a list of suggestions that places itself without this rule.
- **Density.** One density. List rows use `space.8` vertical padding and sit 1 px apart.
- **Layers.** From back to front: the window; the sidebar and the content; the dock of floating controls; menus, popovers, and lists; dialogs, sheets, and the image viewer; then notices. A menu or list opened from inside a dialog stacks above that dialog. Each layer takes its place from a stacking token, never a literal `z-index`: `stack.dock`, `stack.overlay`, `stack.dialog`, and `stack.overlayInDialog`, with `stack.launch` in front of all while the app starts. A menu comes after a dialog's layer (`data-dialog-layer`) in the document's body only when it opens from inside that dialog, and stacks over it. `apps/ade/scripts/check-elevation.mjs` rejects a `z-index` that is not a stacking token, and a surface the body holds (`position: fixed`) without its layer's token: a dialog, sheet, or the image viewer takes `stack.dialog`, the launch view `stack.launch`, and any other `stack.overlay`.

## Shape

- **Radii.** Alone, each kind of element takes its own corner: `radius.sm` for rows, chips, a menu's rows, and mentions, whose fill is the accent at 14%, deepening to 24% under the pointer and while open; `radius.md` for buttons, fields, menus, and popovers; `radius.lg` for messages, the window, and cards in the conversation, such as a question's choices; `radius.xl` for the largest surfaces, input cards, dialogs and sheets, and the first run's choices; `radius.full` for dots, pills, and floating buttons; and `radius.mark.*` for a project's mark.
- **One group, one corner.** Controls that sit together in one group share the group's corner, whatever their own kind takes alone ([craft rules](ade-craft.md), 5).
- **Concentric corners.** A rounded element inside another has the outer radius minus the padding between them, such as a segment inside its group.
- **Lines.** Hairlines are 1 px in a border color token. Focus rings (`focus.ring.width`) and the question bar (`border.width.strong`) are 2 px.
- **Focus rings.** A free-standing control draws its ring outside, at `focus.ring.offset`. A row, a segment, or a scrolling region draws it inside, at `focus.ring.inset`, so its container never clips it and it never overlaps a neighbor.

## Elevation and material

| Layer                                     | Material                                                                                           | Shadow                |
| ----------------------------------------- | -------------------------------------------------------------------------------------------------- | --------------------- |
| Window                                    | The platform's material under `glass.tint`                                                         | The system's own      |
| Sidebar                                   | `color.surface.sidebar` over the window                                                            | none                  |
| Content                                   | `color.surface.workspace`                                                                          | none                  |
| Card on the window                        | A surface token with a `color.border.subtle` inset edge                                            | `shadow.raised`       |
| Menu, popover, list, floating button      | `color.surface.floating` with the overlay blur, with no edge                                       | `shadow.menu`         |
| Dialog, sheet, image viewer               | `color.surface.floating` with the overlay blur and no edge, over the blurred window and its veil   | `shadow.window`       |
| Floating input card, docked question card | `color.surface.floatingCard` with the overlay blur, over the conversation, with no edge            | `shadow.floatingCard` |
| Start card                                | `color.surface.startCard` on the start screen: the input surface, 0.56 in light mode, with no edge | `shadow.raised`       |
| Selected row                              | `color.surface.selected`                                                                           | `shadow.selected`     |

- A CSS `backdrop-filter` appears only on floating controls and overlays over app content.
- Reduced transparency replaces every glass layer with `color.surface.opaque` and turns off every `backdrop-filter`, a dialog's blurred backdrop included; the veil keeps its strength over the unblurred window, so the person still sees where they were. The tokens do it (`dev.lervo.reducedTransparency`), and `apps/ade/scripts/check-settings.mjs` rejects glass a component builds from anything else.
- **No drawn edge on a floating surface.** A menu, popover, list, floating button, dialog, sheet, or the image viewer takes its shape from its shadow, never from a line: `shadow.menu` and `shadow.window` carry a faint outer ring in light mode, and in dark mode the shadow and the glass's fill separate it from the window. A 1 px edge of light (`color.border.window`, now removed) read as a band apart from the body once the body showed what lay behind it (owner, 2026-12-06; ade-glass-body, pli_1a9c2a4a). `apps/ade/scripts/check-elevation.mjs` rejects a line on floating glass, on a floating card, or on any surface that takes a floating shadow: a border, an outline, or a box-shadow beyond the layer's own, such as an inset 1 px ring, in any rule that styles that element, including its states and its pseudo-elements. Only the surface's own focus ring, an outline or a ring under its own `:focus` or `:focus-visible`, is exempt, since it marks the focus, not the edge; so is the input card's ring under `data-keyboard-focus`, which it draws for its field while the field holds a focus that came from the keyboard, and only in the input card's stylesheet. A ring under `:focus-within`, or under a focus that a pseudo-class holds at any depth, as in `:has(:focus)` or `:where(:focus, :not(.x))`, is not, because a menu or a sheet holds its items' focus for as long as it is open, and a border is never exempt.
- **Two blurs.** A floating surface blurs what lies behind it with `glass.overlay.blur`, 12 px, so the lines behind it keep their shape and its body reads as glass, as its rim does. The window behind a dialog or the image viewer blurs with `glass.backdrop.blur`, 30 px in light mode and 28 px in dark mode, so it recedes. The two were one 30 px blur until the owner saw a menu's body read as opaque in ADE 0.26.0 (owner, 2026-12-06; pli_c16d5b46).
- **The veil.** Behind a dialog or a sheet, the window blurs under the glass tint at 35%; behind the image viewer, at 55%, so the window recedes further behind the one image that holds the eye.
- **Two floating depths.** Menus, popovers, lists, and floating buttons hang just above the window and take the close `shadow.menu`. Dialogs, sheets, and the image viewer stand apart from it and take `shadow.window` (owner's choice, 2026-12-04; [craft rules](ade-craft.md), 1). The floating input card and the question card docked above it are floating cards, on `color.surface.floatingCard` with `shadow.floatingCard` and no edge (owner, 2026-12-05).
- In dark mode, a card on the window separates by its edge alone (`shadow.raised` is `none`), and the start card, which has no edge, by its fill, a step lighter than the page (owner's confirmation, 2026-12-05; [craft rules](ade-craft.md), 2); floating surfaces keep their shadows in both modes, because a menu or dialog must still read as lifted over a dark window.

## Motion

The [motion principles](ade-motion.md) are this chapter. In short, motion explains a change and never decorates. Only what changes moves, for at most 200 ms, with opacity and transform, and with the space around what comes and goes. Work in progress loops while it lasts. Blur moves only behind a dialog or the image viewer, on a glass surface as it closes, and on glass that opens with an arriving view. Reduced motion stops all movement and leaves only control color changes.

## Iconography

- Icons are drawn on a 24 px grid with 2 px round-capped strokes, in the current text color.
- Sizes follow their context: 12 px beside caption text, 14 px in list rows, and 16 px in buttons.
- An icon-only control has an accessible name. An icon that is not universally understood also has a visible label.
- The interface uses no emoji.

## Brand

- The stepped-bar logo and its rules are in the visual language. The launch view is the only place the interface shows the mark on its own.
- The product's name is "Lervo" in text, without "the" and without a suffix. The app's name is "Lervo".
- A wordmark for the site follows the logo's geometry. It is defined before the site uses it.

## Imagery

The app uses no illustration or photography of its own; it shows the images a person sends, as they are. Empty states use text and, at most, one icon. The site's imagery is defined with the site and follows the same calm.

## Data display

- **Numbers** use `Intl.NumberFormat` and tabular numerals.
- **Times** are relative within a day, through `Intl.RelativeTimeFormat`, with the absolute time as the accessible description; older times are absolute.
- **Durations** use the largest two units, such as "2 min 30 s".
- **Paths and identifiers** use `type.mono` and truncate in the middle.
- **Diffs and code** use `type.mono` and `color.diff.*`.
- **Charts** for evidence and telemetry use a tokenized categorical palette, defined with the first chart, and label their units.

## Patterns and content

The [craft rules](ade-craft.md) turn the finish the owner expects into rules a change meets or fails: glass for floating surfaces, fill and light instead of drawn lines, one size per group of controls, named actions, locations shown by folder name, menus hung from their control, centered dialogs, nothing that moves into place, overlays whose motion stays visible, and verification in the real app, frame by frame. Every change to the interface is checked against them.

The [patterns and content chapter](ade-design-patterns.md) defines the recurring situations and the writing:

- **Patterns:** status, failures, waiting, navigation and selection, keyboard, input, and notifications.
- **Content:** voice and tone, the glossary the interface and the documentation share, copy rules, localization, and accessible names.

Status words are "Working" and "Needs you". Finished work shows no word ([craft rules](ade-craft.md), 21); "Done" names only a finished piece of work in a work record.

## Components

Each component is specified by its purpose, when to use and not to use it, anatomy, variants, sizes, states, keyboard and screen-reader behavior, motion, content rules, the tokens it reads, and examples. Shared components live in `@lervo/ui` (`packages/ui/`) and know nothing about Lervo concepts; features compose them and add only placement. The [design system plan](../../../roadmap/ade/design-system.md) lists the inventory and the order.

- **The catalog.** `@lervo/catalog` (`packages/catalog/`) renders the foundations from the generated tokens and every shared component in every variant and state, in both modes, with its purpose and when to use it and when not. `pnpm --filter @lervo/catalog dev` serves it. The ADE does not import it, it is the owner's review surface, and the site will import its `entries` as live examples ([ADR-0760](../../../decisions/execution/applications/0760-move-the-design-system-catalog-into-its-own-package.md)).
- **Coverage.** A test fails when a component module in `packages/ui/src/` has no catalog entry, when an entry lacks its use or its limits, or when a variant does not render.
- **The base.** `@lervo/ui/base.css` holds the tokens and the default text, so the app and the catalog start from the same styles.
- **Screens compose; components style.** A feature view in `apps/ade/src/features/` assembles `@lervo/ui` components, and its stylesheet decides only placement: layout, position, the gaps between components, and the sizes that fit them to the screen. A control's shape belongs to its component: its padding, fill, corner, type, color, edge, and states. When a screen needs a control the package lacks, the control first joins `@lervo/ui` as a component or a variant of one, with its states in the catalog, and the screen then uses it. A screen never draws its own button, field, or menu to ship sooner. Two checks hold this. The ESLint rule `lervo-design-system/no-raw-control` ([`eslint-design-system-rule.mjs`](../../../../scripts/quality/lib/eslint-design-system-rule.mjs)) rejects a raw `<button>`, `<input>`, `<textarea>`, or `<select>` in a feature view, and any other element that acts as a control: one with a widget role, editable content, a pointer press handler such as `onClick` or `onPointerUp`, or a key handler beside a tab stop. The `lervo/ade-controls-pending` block of [`eslint.config.js`](../../../../eslint.config.js) turns it off only for the files whose component has not landed yet, each with the component it waits for, and that list only shrinks. A stylesheet check that rejects shape properties in a feature's stylesheet follows (work pli_64510cdc); until it lands, review holds that half, and this paragraph links it when it lands. The [design system plan](../../../roadmap/ade/design-system.md) records what the screens still drew and styled themselves on 2026-12-07, the commands that recount it, and the components the screens lack.

| Component          | Use it for                                                                                                                                                                                                                                                                                                                                                              | Not for                                                                                                                                |
| ------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------- |
| `InputCard`        | A text field and its actions: the instruction (input, stacked) or a reply (floating, one line at rest, open while writing)                                                                                                                                                                                                                                              | Short single values, or forms with several fields                                                                                      |
| `AttachmentTray`   | What waits in an input card to go with its text: image thumbnails, then file chips of the same height, on their own line above the field, starting where its text starts                                                                                                                                                                                                | Images and files already sent, which show in their message                                                                             |
| `FileChip`         | A file attached by path: its type, name, and folder; it shows the file in Finder                                                                                                                                                                                                                                                                                        | Images, which show as themselves, or links and commands                                                                                |
| `ImageViewer`      | One image at full size over the dimmed window, opened from a message or a tray                                                                                                                                                                                                                                                                                          | Content other than images, or choices the person must make                                                                             |
| `ListRow`          | A row of a navigation list, such as a workspace                                                                                                                                                                                                                                                                                                                         | Actions that change data, or rows that need two lines                                                                                  |
| `FloatingButton`   | A way back to where content continues, such as "Jump to latest"                                                                                                                                                                                                                                                                                                         | Primary actions, or anything that must stay on screen                                                                                  |
| `FloatingCard`     | A card over the conversation on the floating-card glass, such as the question card docked above the reply card                                                                                                                                                                                                                                                          | A card on the window, which a fill and a faint inset edge set apart, or menus and popovers                                             |
| `IconButton`       | The one primary action of an input card, such as send                                                                                                                                                                                                                                                                                                                   | A second primary action, or an action that needs words                                                                                 |
| `Button`           | A secondary action in a bar: a quiet icon with a name, such as removing the workspace, or a question's answers, in the hover fill without an outline                                                                                                                                                                                                                    | An input card's primary action, or the failure color for deleting                                                                      |
| `TextField`        | Words a person types: boxed on a sheet's glass, one line or a few lines for a description, or bare as one more line of a card, such as a question's "Other", whose line draws the fill and the keyboard's ring                                                                                                                                                          | The instruction or a reply, which an input card holds, or a rename in place, which `NameField` draws                                   |
| `NameField`        | A name renamed in place, such as a conversation's title, an agent's, or a project's: it opens with the name selected, its place draws the fill in the name's own type, and only a field the keyboard opened shows the ring, until its first key                                                                                                                         | A new name in a creation sheet, which `TextField` draws, or a name that cannot change, which stays text                                |
| `EditableName`     | A name pressed to rename it where it shows, such as a conversation's title or an agent's name, in the type of what holds it: the pointer gives it the quiet fill its field edits in, a press steps that fill, the keyboard's focus draws the ring inside it, and pressing it opens a `NameField`                                                                        | A row's name, which its menu renames so a press still opens the row, or a name that cannot change, which stays text                    |
| `TextButton`       | Words that act inside a line: a link that opens what it names, or quiet words that go somewhere, such as a title's parent                                                                                                                                                                                                                                               | An action that stands alone, which a button names                                                                                      |
| `LineButton`       | A line pressed as a whole, such as a turn summary or a notice that opens to more                                                                                                                                                                                                                                                                                        | A row of a navigation list, which a list row draws                                                                                     |
| `Mention`          | A team agent's @Name in running text that opens a popover about it, as a tinted pill that wraps with the line: backed in the link's tint when a work record backs it, unsent in the failed color's when it called nobody; the tint deepens under the pointer and while the popover is open, and a press lifts it by the pressed step, which keeps the words above 4.5:1 | A name that opens nothing, which stays text, or words that open a conversation, which a text button draws                              |
| `LineIconButton`   | One quiet icon at the end of a line of meta text that opens what it points to, such as where a message from elsewhere came from: a round target that keeps the line's height, the quiet fill under the pointer and while open, and a step on a press                                                                                                                    | An action with its own place in a bar, which a button draws, or a line pressed as a whole                                              |
| `Chip`             | One of a few things, round-ended: an asker's tab, a question's step, or the participants a menu chooses                                                                                                                                                                                                                                                                 | An action, or a choice of more than a few things                                                                                       |
| `Select`           | A short choice inside a card's action bar; an option that cannot be chosen now stays visible, disabled, with the reason in its text                                                                                                                                                                                                                                     | A form field that needs a visible label                                                                                                |
| `SegmentedControl` | Switching how one object is shown                                                                                                                                                                                                                                                                                                                                       | Navigation between objects, or more than three options                                                                                 |
| `Kbd`              | The shortcut of the action beside it                                                                                                                                                                                                                                                                                                                                    | Prose about shortcuts                                                                                                                  |
| `InlineAlert`      | A failure where it happened, with its code                                                                                                                                                                                                                                                                                                                              | Warnings without action, or success                                                                                                    |
| `StatusDot`        | The needs-you sign beside a conversation or project, with an accessible name                                                                                                                                                                                                                                                                                            | Work in progress, decoration, or finished work                                                                                         |
| `StatusRing`       | Status around marks: an agent's own mark, or the agents working in a conversation's row; blue and breathing while work runs, amber and still while it needs the person                                                                                                                                                                                                  | Projects, which carry no mark status                                                                                                   |
| `WorkingLine`      | What the open conversation's agent is doing now, or the core creating its workspace                                                                                                                                                                                                                                                                                     | Workspaces that are not open, known progress, or a person's action                                                                     |
| `DisclosureCaret`  | The caret of a line that opens, such as a tool line, a turn summary, a notice, a footer notice, the project switcher, or a sidebar fold: it turns with what it opens, over `enter` and `leave`                                                                                                                                                                          | A menu's or a select's arrow, which stays still, or a caret a view turns with its own transition, which the motion check fails         |
| `FoldMark`         | The fold at the end of a row whose children it shows or hides, such as a conversation's sub-conversations, for the pointer only: the row's arrow keys fold it, so it takes no tab stop, and its target shows a press                                                                                                                                                    | The only way to show what a row holds, or a line that opens its own details, which a line button with a disclosure caret draws         |
| `Presence`         | Anything a view shows only sometimes: it fades in and out, and the lint rule requires it or a named motion pattern                                                                                                                                                                                                                                                      | Whole views, or rows that leave a list                                                                                                 |
| `ViewPresence`     | The main area's change of views, between the start screen and a workspace and between workspaces: the old view fades out as a still copy and the new view fades in halfway through                                                                                                                                                                                      | A change within one view, which uses `Presence`, or content whose leaving copy must stay interactive, because the copy takes no clicks |
| `Waiting`          | Every other wait, where it happens: a person's action in place of its control, a view opening, or reaching the session host                                                                                                                                                                                                                                             | An agent's work, paging, or text with an ellipsis or "Loading"                                                                         |
| `PaneHeader`       | The main area's title bar                                                                                                                                                                                                                                                                                                                                               | Section titles inside a pane                                                                                                           |
| `Mark`             | A project's or an agent's identity: its image, or its first letter on a color from its ID, small in rows and large at the head of a profile                                                                                                                                                                                                                             | Status, which `StatusRing` and `StatusDot` carry, or a row that is not its owner's (craft rules, 20)                                   |
| `MarkButton`       | A project's or an agent's mark pressed to change its image, such as at the head of a profile: the mark is the whole button, and a press darkens it a step as it does a photo                                                                                                                                                                                            | A mark beside a name in a row, which opens nothing, or an action with words                                                            |
| `ImageButton`      | An image that opens at full size, in a message or in an input card's tray: the image is the whole button, it brightens under the pointer and darkens a step held down, a quiet fill holds its place until it is read, and one still being prepared is faint and cannot be pressed                                                                                       | A project's or an agent's mark, which `MarkButton` draws, or a picture that opens nothing                                              |
| `LervoMark`        | The Lervo logo on its own: the launch view and the first run's welcome                                                                                                                                                                                                                                                                                                  | An agent or a project, which `Mark` shows, or decoration elsewhere                                                                     |
| `PopoverMenu`      | The interface's own menu, hung from its control as glass; used where an item opens another overlay (craft rules, 15)                                                                                                                                                                                                                                                    | A menu whose items open no overlay, such as a project's context menu, which stays the system's (craft rules, 15)                       |
| `Popover`          | A small glass surface hung from what opened it, such as a mention's popover or a list above the working line; the window's body draws it, placed inside the window before its first frame                                                                                                                                                                               | Named actions, which `PopoverMenu` holds, or anything that needs its own window, which `Sheet` holds                                   |
| `Sheet`            | A dialog centered over the blurred window, for a creation that needs fields, such as adding a project or hiring an agent (craft rules, 11 and 12)                                                                                                                                                                                                                       | A small edit, which stays in its row, or a choice a menu can hold                                                                      |
| `SectionHeading`   | A quiet heading over a list in the sidebar or a profile, with an optional add button                                                                                                                                                                                                                                                                                    | A pane's or dialog's title, or a heading inside a message                                                                              |
| `SuggestionList`   | Suggestions above the caret while typing, such as the agents an `@` can mention                                                                                                                                                                                                                                                                                         | A menu opened from a control, which is `PopoverMenu`, or choices that stay on screen                                                   |
| `useScrollEdges`   | A scrolling list whose rows run past an edge: it fades the rows at that edge, and only while rows hide beyond it                                                                                                                                                                                                                                                        | A list that never scrolls, or a fade painted in a color                                                                                |
| Icons              | Size `sm` beside captions, `md` in rows, `lg` in buttons                                                                                                                                                                                                                                                                                                                | Emoji, or an icon-only control without a name                                                                                          |

## Accessibility

- WCAG 2.2 AA: contrast of 4.5:1 for text and 3:1 for graphics and focus indicators.
- Every control is reachable and operable by keyboard, and focus is always visible. An overlay takes focus as it opens and, as it closes, gives it back to the control that opened it.
- Targets are at least 24 × 24 px (`size.target.min`). A smaller control, such as a fold beside a row's label, widens its hit area to it without taking more space.
- Roles, names, and live regions describe the interface to screen readers.
- Reduced motion, reduced transparency, increased contrast, and text scaling are honored. `⌘+` and `⌘−` zoom the window, and every layout holds at 200% of the smallest window.

### The 2026-11-23 pass

Design system step 4 checked the start screen, a conversation, and the catalog in headless WebKit:

- **Automated.** axe-core 4 found no WCAG 2.2 A or AA violation on the opaque material in either mode.
- **Contrast.**
  - Rendered pixels on the opaque material gave every text at least 4.5:1 in both modes.
  - Under increased contrast, every text reached 7:1 except a shortcut label at 5.65:1.
  - The native material's ratios come from the real-window measurement in the visual language.
- **Keyboard.** Every control took focus in visual order with a visible ring. Containers draw the ring for their fields.
- **Gaps closed.**
  - Increased contrast had no effect, so the tokens gained `dev.lervo.contrast`.
  - The window could not zoom, so zoom keys were enabled.
  - A zoomed window would hide the workspace list, so the list now narrows instead.
- **Open.** On the native material, the tertiary text on a selected row over a white backdrop in dark mode was not measured on a real window. S1.6b's real-window run measures it.
- **Found later.** On 2026-12-04 the craft audit found that in OS dark mode the dark-mode token block outranks the increased-contrast and reduced-transparency blocks, so neither setting takes effect there; this pass did not catch it. The token build's fix closes it, and from then on the pass checks both settings in both modes.

## Platforms

- macOS shows the native window material and controls. Windows uses Mica or Acrylic. Linux and WSL use the opaque surfaces.
- Shortcuts use each platform's command modifier, and labels come from the catalog.
- Layout, behavior, and contrast are the same on every host.

## Governance

- A new token, component, variant, or pattern starts with its usage in this specification and joins the catalog with a demo before it ships.
- A pull request that changes a feature view adds no control and no shape of its own: what the screen lacks goes into `@lervo/ui` first, as **Screens compose; components style** under [Components](#components) says. ESLint holds the control half on every push and pull request: `lervo-design-system/no-raw-control` ([`eslint-design-system-rule.mjs`](../../../../scripts/quality/lib/eslint-design-system-rule.mjs), tested in [`eslint-design-system-rule.test.mjs`](../../../../scripts/quality/test/eslint-design-system-rule.test.mjs)) fails a control a feature view draws itself. The stylesheet half has no check yet, so review holds it.
- Breaking a token's or component's contract follows a deprecation: the old name stays until no consumer reads it.
- The design system's checks run with `pnpm ade:check`: generated outputs, the motion check, and the literal-value check. The catalog's coverage runs with `pnpm --filter @lervo/catalog check`, in the same CI job.
- A pull request that changes the interface answers the [ADE review checklist](ade-review-checklist.md).
- A pull request that changes `@lervo/ui`, `@lervo/design-tokens`, or a screen's layout reruns the accessibility pass and compares the catalog with `main` in headless WebKit, and records both results. This comparison catches regressions between builds; it does not replace the real-window check and review checklist of the [craft rules](ade-craft.md) (rule 17). The accessibility pass is axe-core, rendered contrast on the opaque material in both modes, a keyboard walk, and the smallest window at 200% zoom. `packages/catalog/scripts/check-accessibility.mjs` (`pnpm --filter @lervo/catalog test:accessibility`) runs it over the catalog in headless WebKit: axe-core's WCAG 2.2 A and AA rules; every text's contrast measured from the drawn pixels of its own words, 4.5:1 or 3:1 for large text, so nothing drawn between two of its words, such as an icon or a code chip, counts as their ink. It skips, and counts on its summary line without failing: disabled controls, rows under a scrolling list's edge fade, text below full opacity, which only a fade or a dimmed control draws, text under another mask, such as a folded message's last line, and hidden text. Faint text, which may have the lowest contrast, is therefore not measured. Before measuring, it proves it fails pale words beside a dark chip; an Option-Tab walk in which every stop must draw a ring, nothing may hold focus, and every control must be reached; and each demo at 480 by 300 px, where no word may run past the window or be cut without an ellipsis. It does not see the glass material, the real window, or a screen reader's speech. The ADE workflow's layout job runs the accessibility pass on every pull request that changes the ADE or its design system packages, since twelve of its findings reached `main`; the catalog comparison, `pnpm --filter @lervo/catalog compare`, stays local and fails on a section that differs by one byte or is gone ([ADR-0742](../../../decisions/execution/applications/0742-move-the-ade-design-system-into-design-tokens-and-ui-packages.md), [ADR-0760](../../../decisions/execution/applications/0760-move-the-design-system-catalog-into-its-own-package.md)).
- **Packaging.** The token file, its generators, and its outputs live in `@lervo/design-tokens`, and the shared components in `@lervo/ui`. Both are private workspace packages that the ADE, and later the site, import only by their roots. The catalog is a third, `@lervo/catalog`, which imports only those two and which only the site may import ([ADR-0760](../../../decisions/execution/applications/0760-move-the-design-system-catalog-into-its-own-package.md)). Each component has a folder of its own name with an `index.ts`. ESLint rejects deep imports and flat files, and an ADE check rejects stylesheet and HTML paths into the packages ([ADR-0742](../../../decisions/execution/applications/0742-move-the-ade-design-system-into-design-tokens-and-ui-packages.md)).
