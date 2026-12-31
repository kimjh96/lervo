# Lervo ADE visual language

Status: `proposed`
As of: 2026-11-23

The [design system](ade-design-system.md) is the entry to the ADE's design language, foundations, and usage rules; this document is its chapter on glass, color, type, space, elevation, icons, the logo, and copy. This document defines the design tokens and visual rules of the Lervo ADE that [ADR-0613](../../../decisions/execution/applications/0613-host-provider-clis-in-a-first-party-development-environment.md) proposes. The owner chose the direction from mockups: restrained glass, light and dark modes, essentials only, two status colors, and the stepped-bar logo. Since S1.5a the token file described at the end is canonical, and this document describes it.

Values here supersede the mockup values where they differ. The glass follows the mockups: the window shows the desktop through the native material and a tint at the mockups' opacity, as measured on the real window below.

## Glass

- **Native window material.** The window uses the platform's own window material: `fullScreenUI` vibrancy on macOS, and Mica or Acrylic on Windows. A CSS `backdrop-filter` inside the webview cannot see the desktop behind the window, so it never produces window glass. On 2026-11-23 the macOS `sidebar` material, which S1.5a used, showed almost no desktop color under any tint; `fullScreenUI` came closest to the approved mockups over their own backdrop.
- **The material stays on.** The window keeps its material when it is not the active window, so the glass does not turn into a flat panel when the user works in another app.
- **One tint for the window.** The whole window carries the `glass.tint` layer over the material, as in the mockups. The document draws it, so the launch view and the frame sit on the same surface. The workspace list and the selected workspace add their lighter surfaces on top.
- **The shell names the material.** Before the page's first paint, the shell sets `data-material` on the document: `native` on macOS, where it draws the material, and `opaque` elsewhere. The first frame therefore already shows the right surface.
- **Platforms without a material.** Linux and WSL draw the opaque surface tokens. The layout, behavior, and contrast stay the same; only the translucency differs.
- **Floating controls.** The reply card and "Jump to latest" float over the conversation with the overlay blur, the reply card on `color.surface.floatingCard` and "Jump to latest" on `color.surface.floating`, and the conversation runs beneath them to the bottom of the window, where it fades out. The owner asked for this on 2026-11-23, because a reply card that kept its own band looked rigid. S1.6b measures scrolling with them.
- **In-app overlays.** Short-lived overlays, such as the command palette and menus, may use the same CSS `backdrop-filter` over app content.
- **Fallbacks.** When the OS asks for reduced transparency or increased contrast, or when the device is in a low-power mode, every glass surface switches to its opaque token.

| Token                    | Dark                  | Light                 |
| ------------------------ | --------------------- | --------------------- |
| `glass.tint.color`       | `#14161D`             | `#FAFBFD`             |
| `glass.tint.opacity`     | `0.75`                | `0.60`                |
| `glass.overlay.blur`     | `12px`, saturate 150% | `12px`, saturate 160% |
| `glass.overlay.reach`    | `3`                   | `3`                   |
| `glass.overlay.capBlend` | `darken`              | `lighten`             |
| `glass.backdrop.blur`    | `28px`, saturate 150% | `30px`, saturate 160% |
| `glass.veil.dialog`      | `0.35`                | `0.35`                |
| `glass.veil.image`       | `0.55`                | `0.55`                |

The veils set how strongly `glass.tint.color` covers the blurred window behind a dialog and behind the image viewer.

The two blurs do different work. `glass.backdrop.blur` makes the window behind a dialog or the image viewer recede, so it is large. `glass.overlay.blur` sits under a floating glass surface, such as a menu, "Jump to latest", or the reply card, and stays small enough that the lines behind the surface keep their shape. Under a 30 px blur, a line of text, about 24 px tall, averaged into one flat fill, so a menu's body read as an opaque sheet; only its rim, where WebKit's blur has less behind it to average, showed what was behind (owner, 2026-12-06; pli_c16d5b46).

Every floating surface takes its backdrop from `glass.overlay.reach` blur radii past each edge and is cut back to its shape. WebKit blurs only what lies behind the element itself and stretches the row at its edge outward, so on the surface's own box a line of text that the edge crossed was smeared into it, brighter than the same line inside it.

A cap, `color.surface.floatingCap`, lies over the glass and under what the surface holds. `glass.overlay.capBlend` lets through nothing brighter than the cap in dark mode (`#383A41`) and nothing darker in light mode (`#E8EAEE`). The cap is about the tone that bright text behind the glass already comes to, so lines of regular text keep their shape, and a bright image behind a surface is held to that tone instead of taking the words under 4.5:1. An image brighter than the cap everywhere shows as that one tone in dark mode, and so do dense lines of semibold text behind a card, whose fill is the lightest: measured in the real app, the mean of the three channels ran from 57 to 59 across a card over regular text, where it had run from 57 to 61 without the cap, and stayed at 59 over semibold text.

## Reduced transparency

When the platform asks for reduced transparency, these tokens change in both modes, and every glass layer becomes the opaque surface. The veils keep their strength, so the window still shows, unblurred and dimmed, behind a dialog or the image viewer.

| Token                        | Value                  |
| ---------------------------- | ---------------------- |
| `glass.tint.color`           | `color.surface.opaque` |
| `glass.tint.opacity`         | `1`                    |
| `glass.overlay.blur`         | `0px`                  |
| `glass.backdrop.blur`        | `0px`                  |
| `glass.overlay.saturate`     | `1`                    |
| `color.surface.floating`     | `color.surface.opaque` |
| `color.surface.floatingCard` | `color.surface.opaque` |

The cap over the glass keeps its value: the opaque surface is darker than the cap in dark mode and lighter in light mode, so the cap changes nothing there.

## Color

Each token is semantic. Components use tokens, never raw values.

| Token                          | Dark                      | Light                    | Use                                                                                |
| ------------------------------ | ------------------------- | ------------------------ | ---------------------------------------------------------------------------------- |
| `color.surface.opaque`         | `#1A1C23`                 | `#F4F5F8`                | The window when glass is off                                                       |
| `color.surface.sidebar`        | `rgba(255,255,255,0.03)`  | `rgba(255,255,255,0.35)` | The workspace list over the window surface                                         |
| `color.surface.input`          | `rgba(255,255,255,0.05)`  | `rgba(255,255,255,0.80)` | Instruction and reply inputs                                                       |
| `color.surface.floating`       | `rgba(30,32,40,0.62)`     | `rgba(255,255,255,0.62)` | Menus, popovers, dialogs, and controls over the conversation                       |
| `color.surface.startCard`      | `rgba(255,255,255,0.05)`  | `rgba(255,255,255,0.56)` | The start screen's instruction card on the window, with no edge                    |
| `color.surface.floatingCard`   | `rgba(46,49,60,0.54)`     | `rgba(255,255,255,0.56)` | The floating input card and the question card docked above it, with no edge        |
| `color.surface.floatingCap`    | `#383A41`                 | `#E8EAEE`                | The tone nothing behind a floating surface passes, whatever image lies there       |
| `color.surface.selected`       | `rgba(255,255,255,0.08)`  | `rgba(255,255,255,0.85)` | The selected workspace                                                             |
| `color.surface.hover`          | `rgba(255,255,255,0.048)` | `rgba(255,255,255,0.51)` | A row under the pointer on the window or the sidebar                               |
| `color.surface.hoverFilled`    | `rgba(255,255,255,0.048)` | `rgba(20,30,50,0.04)`    | A row or control under the pointer on a filled surface, such as an input or a card |
| `color.surface.selectedFilled` | `rgba(255,255,255,0.08)`  | `rgba(20,30,50,0.07)`    | A chosen row on a filled surface, such as a question's checked choice              |
| `color.surface.workspace`      | `rgba(255,255,255,0)`     | `rgba(255,255,255,0.35)` | The selected workspace's conversation over the window glass                        |
| `color.surface.code`           | `rgba(255,255,255,0.06)`  | `rgba(20,30,50,0.05)`    | Code blocks and inline code in agent messages                                      |
| `color.surface.userMessage`    | `rgba(255,255,255,0.08)`  | `rgba(20,30,50,0.06)`    | The user's messages in the conversation                                            |
| `color.border.subtle`          | `rgba(255,255,255,0.06)`  | `rgba(20,30,50,0.07)`    | Dividers                                                                           |
| `color.border.default`         | `rgba(255,255,255,0.12)`  | `rgba(20,30,50,0.10)`    | Inputs and controls                                                                |
| `color.text.primary`           | `#ECEEF3`                 | `#161B26`                | Body text and titles                                                               |
| `color.text.secondary`         | `#B4BAC7`                 | `#454D5C`                | Supporting text                                                                    |
| `color.text.tertiary`          | `#A3AAB7`                 | `#4C5361`                | Labels, hints, and timestamps                                                      |
| `color.text.highlight`         | `#ECEEF3`                 | `#B4BAC7`                | The band of light that sweeps across a wait's words                                |
| `color.text.link`              | `#A9C1FF`                 | `#2848AA`                | Inline actions such as "View diff"                                                 |
| `color.accent`                 | `#7AA2F7`                 | `#3A64D8`                | The brand blue: primary buttons, focus, the logo's last bar                        |
| `color.onAccent`               | `#0B1020`                 | `#FFFFFF`                | Text and icons on the accent                                                       |
| `color.status.working`         | `#7AA2F7`                 | `#3A64D8`                | The agent is working                                                               |
| `color.status.needsYou`        | `#F2B661`                 | `#975C06`                | The workspace needs the user                                                       |
| `color.status.failed`          | `#F29A8E`                 | `#B42318`                | A stage or session failed                                                          |
| `color.status.info`            | `#8DB8D6`                 | `#3B6E8F`                | A Lervo notice that informs, with nothing lost and nothing asked                   |
| `color.diff.added`             | `#8FD3B6`                 | `#1A7F5A`                | Added lines                                                                        |
| `color.diff.removed`           | `#F29A8E`                 | `#B42318`                | Removed lines                                                                      |

The floating card's fill was 0.80 in dark mode and 0.86 in light mode from 2026-12-05. The owner found it dense, a white slab over the window, and chose 0.54 and 0.56 (owner, 2026-12-06; mockup ade-owner-feedback-0606, item 1). They were chosen under a 30 px blur, which became 12 px the same day. "Contrast evidence" has what text keeps on the card under the present blur.

Finished work has no status color. Every status, whether a dot, a ring, or a working title, has a text equivalent for assistive technology.

## Contrast evidence

Ratios use the WCAG 2 relative-luminance formula. On 2026-11-23 the shell ran on the owner's Mac in each mode over five full-screen backdrops behind the window: white, black, mid gray (`#808080`), saturated yellow (`#FFD666`), and saturated blue (`#285AC8`). Screen captures of the window gave the background behind the workspace list, the start screen, and the terminal, and each text token was compared with the worst of them. Text pixels are the opaque token colors, so the ratio is exact for each sampled background.

| Token                              | Dark worst ratio | Light worst ratio | Threshold     |
| ---------------------------------- | ---------------- | ----------------- | ------------- |
| `color.text.primary`               | 9.48             | 10.18             | 4.5 (text)    |
| `color.text.secondary`             | 5.65             | 5.03              | 4.5 (text)    |
| `color.text.tertiary`              | 4.71             | 4.57              | 4.5 (text)    |
| `color.text.link`                  | 6.16             | 4.78              | 4.5 (text)    |
| `color.status.working`             | 4.37             | 3.11              | 3.0 (graphic) |
| `color.status.needsYou`            | 6.10             | 3.22              | 3.0 (graphic) |
| `color.onAccent` on `color.accent` | 7.52             | 5.26              | 4.5 (text)    |

`color.status.info` is a calm blue a step toward cyan and less saturated than the accent (hue 204 against 224, saturation 0.42 against 0.67), so an information notice never reads as pressable as send and links do; its icon reads at 4.5:1 or more on its own 9% tint (owner, 2026-12-06; mockup ade-tool-lines). Measured on the opaque surface, the icons read on their tints at 4.50 (information), 4.45 (warning), and 5.30 (failure) in light mode and at 6.9 or more in dark mode, and at 4.15 or more under the pointer's 14% tint; the secondary sentence reads at 6.2 or more on every tint.

The worst backgrounds are the black backdrop in light mode and the white backdrop in dark mode. Three light colors and the dark tertiary text are slightly darker or lighter than S1.5a's values so that they pass there; the dark tint is stronger than the light one for the same reason. S1.5a's tint of `0.88` had passed a blended estimate but hid the glass that the owner approved.

**Floating cards over the conversation.** On 2026-12-25 the real app showed the reply card and a failure card over lines of dense, semibold Korean text in the primary color, which replaced the conversation's own. The lines stood at 8 places, 3 px apart, so an edge of the card crossed one at some of them. Each ratio is the lowest over the 8 places, in one run in each mode before and two now, for the token's color against the brightest glass (dark) or the darkest (light) inside the failure card. Before is the card whose glass blurred only its own box; past the edge is the card whose glass reached beyond it, not yet capped.

| Token                  | Dark before | Dark, past the edge | Light before | Light, past the edge | Threshold     |
| ---------------------- | ----------- | ------------------- | ------------ | -------------------- | ------------- |
| `color.text.primary`   | 6.16        | 9.36                | 11.37        | 14.98                | 4.5 (text)    |
| `color.text.secondary` | 3.67        | 5.58                | 5.61         | 7.40                 | 4.5 (text)    |
| `color.text.tertiary`  | 3.06        | 4.65                | 5.10         | 6.72                 | 4.5 (text)    |
| `color.status.failed`  | 3.33        | 5.06                | 4.34         | 5.72                 | 4.5 (text)    |
| `color.accent`         | 2.84        | 4.31                | 3.47         | 4.57                 | 3.0 (graphic) |

On the line of the reply card's placeholder, the tertiary color now reads at 4.64 in dark mode and 6.42 in light mode. The accent colors no text on a floating card. While files are dragged over the window, the card's tint brightens the dark glass, over which the tertiary color reads at 4.25, so the placeholder takes the secondary color, at 5.09, until they leave.

**Every floating surface, over text and images.** On 2026-12-25 the real app, 1280 px wide, showed one surface of each kind, wearing the app's own glass, over lines of dense text, a white image, a black image, and a drawn picture of many tones, in one run in each mode. Before is the build where only the cards' glass reached past the edge and nothing was capped (`ed0478909`); after is every surface on the shared, capped glass (`5335626e9`). Each ratio is the lowest of the text colors (`color.text.primary`, `secondary`, `tertiary`, `link`, and `color.status.failed`) against the worst place inside the surface, which is the tertiary color in dark mode and the failure color in light mode. Before, the link color was not read. Over an image, the ratio is the lowest over the images.

| Surface         | Dark, text: before | after | Dark, image: before | after | Light, text: before | after | Light, image: before | after |
| --------------- | ------------------ | ----- | ------------------- | ----- | ------------------- | ----- | -------------------- | ----- |
| Floating button | 4.64               | 5.88  | 1.97                | 4.87  | 4.79                | 5.47  | 2.45                 | 5.46  |
| Menu            | 4.43               | 5.88  | 1.97                | 4.87  | 4.65                | 5.47  | 2.45                 | 5.46  |
| Popover         | 4.49               | 5.88  | 1.97                | 4.87  | 4.66                | 5.47  | 2.45                 | 5.46  |
| Floating card   | 4.92               | 4.94  | 1.38                | 4.87  | 5.35                | 5.46  | 2.03                 | 5.46  |
| Sheet           | 6.37               | 6.39  | 3.13                | 4.87  | 5.87                | 5.71  | 3.58                 | 5.46  |

A popover wears the menu's glass, so the two share their numbers after. The accent reads at 4.51 or more in dark mode and 4.36 or more in light mode; it colors marks there, which need 3.0. `packages/design-tokens/test/floating-contrast.test.ts` computes each color against the cap and fails when a color falls under its threshold. It also computes a menu's chosen row, where the faint words take the secondary color, 4.56 in dark mode, and the floating button's words under the pointer, 4.66 in dark mode in the secondary color. A held row or button keeps that fill, so it needs no number of its own. These two are computed over the cap and not measured on the screen.

## Typography

- **Families.** The interface uses Inter. Code uses JetBrains Mono. Both ship under the SIL Open Font License and are subset to the scripts of the shipped catalogs.
- **Other scripts.** Conversation text in other scripts, such as Korean, falls back to the system fonts: Apple SD Gothic Neo on macOS, Malgun Gothic on Windows, and Noto Sans CJK on Linux. The ADE does not bundle CJK fonts, which would exceed the size budget.

| Token          | Size    | Weight | Line height | Use                              |
| -------------- | ------- | ------ | ----------- | -------------------------------- |
| `type.display` | 28 px   | 500    | 1.25        | The start screen question        |
| `type.title`   | 18 px   | 600    | 1.35        | Titles                           |
| `type.input`   | 15 px   | 400    | 1.55        | The instruction input            |
| `type.body`    | 14.5 px | 400    | 1.7         | Conversation text                |
| `type.list`    | 13.5 px | 400    | 1.4         | The workspace list               |
| `type.note`    | 13 px   | 400    | 1.6         | Explanations and inline errors   |
| `type.meta`    | 12.5 px | 400    | 1.4         | Activity lines and Lervo notices |
| `type.caption` | 11.5 px | 400    | 1.4         | Repository labels and hints      |
| `type.mono`    | 13 px   | 400    | 1.75        | Code and identifiers             |

## Space, radius, and layout

- **Space.** The scale uses 2 px steps up to 16 and 4 px steps above: 2, 4, 6, 8, 10, 12, 14, 16, 20, 24, 28, 32, 36, 48.
- **Radius.** `radius.sm` 8 px for rows, `radius.md` 10 px for buttons, `radius.lg` 14 px for the window and messages, `radius.xl` 16 px for inputs, and `radius.full` for dots.
- **Layout.** The workspace list is 232 px wide. Headers are 48 px tall. The conversation and its input are at most 720 px wide. The window's minimum size is 960 × 600 px. Below 760 px of width, which a zoomed window reaches, the workspace list narrows to 160 px (`layout.sidebarMinWidth`) and stays.

## Sizes, states, and focus

| Token                                         | Value           | Use                                                                                                                                                            |
| --------------------------------------------- | --------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `size.control.sm` / `md` / `lg`               | 24 / 28 / 34 px | Segments, chips, and icon buttons in input cards                                                                                                               |
| `size.dot.default` / `attention`              | 6 / 7 px        | The working line's dot; the needs-you dot                                                                                                                      |
| `size.ring.width` / `gap`                     | 1.5 / 3 px      | The status ring around an agent's mark, and how far it sits outside the mark                                                                                   |
| `size.icon.sm` / `md` / `lg`                  | 12 / 14 / 16 px | Icons beside captions, in rows, and in buttons                                                                                                                 |
| `size.target.marker`                          | 20 px           | A quiet round target inside a line of text, such as a speaker line's origin marker; its hit area widens to `size.target.min`                                   |
| `size.demo`                                   | 200 px          | A catalog demo's box that something scrolls or changes inside                                                                                                  |
| `size.logo.launch`                            | 96 px           | The mark in the launch view, two pixels per grid unit, so its edges stay sharp at every scale                                                                  |
| `size.logo.welcome`                           | 72 px           | The mark above the first run's welcome, one and a half pixels per grid unit                                                                                    |
| `opacity.disabled`                            | 0.45            | A control that cannot act now                                                                                                                                  |
| `opacity.tint.unsent` / `unsentActive`        | 0.10 / 0.15     | A mention not sent, in the failure color: the most that keeps its text at 4.5:1 on the darkest backdrop in both modes (owner, 2026-12-03)                      |
| `opacity.tint.dropping`                       | 0.05            | The accent over an input card while files are dragged over it                                                                                                  |
| `opacity.tint.selection`                      | 0.30            | The accent behind selected text in a field that draws its own text                                                                                             |
| `opacity.tint.shimmer`                        | 0.10            | The primary text color in the band that sweeps a preparing image                                                                                               |
| `opacity.tint.notice` / `noticeFailure`       | 0.09 / 0.08     | A notice's fill in its severity's color: information and warnings, and failures                                                                                |
| `opacity.tint.noticeActive`                   | 0.14            | A notice's fill under the pointer, when pressing it opens what it says more about                                                                              |
| `filter.imageHover`                           | 1.08            | How much brighter an image in a message shows under the pointer                                                                                                |
| `opacity.tint.hover`                          | 0.08            | The primary text color a control with its own fill, such as the accent or the floating glass, mixes into that fill under the pointer and while it is held down |
| `layout.overlayMaxHeight`                     | 50vh            | The most a list opened over the conversation takes of the window's height before it scrolls                                                                    |
| `focus.ring.width` / `offset` / `inset`       | 2 / 2 / −2 px   | Focus rings outside a control, or inside a row or segment                                                                                                      |
| `border.width.strong`                         | 2 px            | The question bar                                                                                                                                               |
| `underline.width` / `offset`                  | 1.5 / 3 px      | The dotted line under a name that called nobody, and how far under the baseline it stands                                                                      |
| `font.weight.regular` / `medium` / `semibold` | 400 / 500 / 600 | The only weights                                                                                                                                               |
| `layout.startMaxWidth`                        | 640 px          | The start screen column                                                                                                                                        |
| `layout.bubbleMaxWidth`                       | 80%             | The user's message bubbles                                                                                                                                     |

The palette (`palette.*`) holds the solid colors that the semantic color tokens alias. It is a primitive tier: components never read it, and the stylesheet does not expose it.

## Elevation

| Token                 | Dark                                                        | Light                                                                                 |
| --------------------- | ----------------------------------------------------------- | ------------------------------------------------------------------------------------- |
| `shadow.window`       | `0 30px 80px rgba(0,0,0,0.45)`                              | `0 30px 70px rgba(40,52,80,0.18)`, with a 1 px `rgba(20,30,50,0.06)` ring             |
| `shadow.menu`         | `0 8px 24px rgba(0,0,0,0.40)`, `0 1px 3px rgba(0,0,0,0.30)` | `0 6px 20px rgba(40,52,80,0.14)`, `0 1px 3px rgba(40,52,80,0.08)`, with the 1 px ring |
| `shadow.floatingCard` | `0 12px 32px rgba(0,0,0,0.38)`                              | `0 1px 2px rgba(40,52,80,0.06)`, `0 8px 28px rgba(40,52,80,0.11)`, with no ring       |
| `shadow.raised`       | `0 0 0 transparent`; edges and fills separate layers        | `0 8px 24px rgba(40,52,80,0.08)`                                                      |

## Motion

[Lervo ADE motion](ade-motion.md) defines the motion principles, the motion tokens, and the catalog of every animated pattern. In short, motion explains a change and never decorates. It moves only opacity and transform, lasts at most 200 ms, and stops entirely when nothing is working or the user prefers reduced motion.

## Icons

Icons are drawn on a 24 px grid with 2 px round-capped strokes and render at 12, 14, or 16 px in the current text color. The interface uses no emoji.

## Increased contrast

When the platform asks for more contrast, these tokens change, and every other token keeps its value.

| Token                  | Dark                     | Light                   |
| ---------------------- | ------------------------ | ----------------------- |
| `glass.tint.opacity`   | `1`                      | `1`                     |
| `color.text.secondary` | `{palette.neutral.100}`  | `{palette.neutral.925}` |
| `color.text.tertiary`  | `{palette.neutral.300}`  | `{palette.neutral.650}` |
| `color.border.subtle`  | `rgba(255,255,255,0.16)` | `rgba(20,30,50,0.20)`   |
| `color.border.default` | `rgba(255,255,255,0.30)` | `rgba(20,30,50,0.32)`   |

## Logo

- **Geometry.** On a 48-unit grid, three bars of 24 × 9 units with a 4.5-unit corner radius sit at (7, 8), (12, 19.5), and (17, 31).
- **Color.** The first two bars use the text color at 38% and 68% opacity. The last bar uses `color.accent`.
- **Monochrome.** Where a platform requires one color, such as the macOS menu bar, all three bars use that color with the same opacity steps.
- **App icon.** The mark fills 55% of a rounded-square tile with a `#2C3754` to `#151A27` gradient.
- **Clear space and size.** Keep at least one bar height (9 units) clear on every side. The minimum size is 16 px.
- **Launch view.** From the window's first frame until the first screen is ready, the full-color mark shows at `size.logo.launch` in the center of the window's surface. It has no text and no progress indicator. The motion principles' "Launch" pattern times its exit.
- **Welcome.** The first run shows the full-color mark at `size.logo.welcome` (72 px) above its welcome, where the launch view's mark gives way to it.
- **Misuse.** Do not recolor the first two bars, reorder the opacity steps, rotate the mark, or add glass, blur, or shadow to it.

## Interface copy

- The application is called Lervo wherever a user sees it: the window, the menu bar, the Dock, and notifications. "ADE" names the desktop application only inside the project.
- All text comes from the message catalogs. English is the only shipped catalog.
- Copy follows the `writing_en-human` policy. It uses sentence case and concrete verbs.
- Status words are "Working", "Needs you", and "Done".
- Results state what Lervo verified and what it did not, such as "3 checks passed" or "1 file changed, not committed". Copy never celebrates or claims more than the evidence shows.

## Token file

`packages/design-tokens/tokens.json` holds these tokens in the W3C Design Tokens Community Group format. `pnpm --filter @lervo/design-tokens generate` writes the CSS custom properties from it, and components and themes read only the generated outputs. When a value here and the token file differ, the token file wins.
