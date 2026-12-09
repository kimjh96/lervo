<!-- lervo-release package="@lervo/ade" version="0.27.0" schema="1" -->

Needs the Lervo CLI 0.72.0 or later.

## What's changed

- A changed view in the main area keeps arriving until its own fade ends, so a conversation placed on a late first frame no longer fades again inside it
- A conversation shows a quiet line when an agent measures whether agents' memory works with lervo agent memory report.
- A line opened at the end of a conversation stays in place as its details open, and every disclosure caret turns with its space instead of ahead of it.
- A menu or popover closes when a scroll moves its opener or its opener goes inert, so it never hangs where its opener was.
- A next step you gave or hold opens its work too: its popover names you as "You", says what was asked, and says a question left with you waits for you.
- A sidebar conversation that arrives fades in once; switching to another project and back no longer replays its arrival
- A sidebar footer notice now darkens only when you press the part that opens it, not when you press its Restart or Try again button.
- An image moved back to while it still fades out in the image viewer fades in whole again, so the two images add up to one image in every frame instead of dimming the stage
- Buttons, rows, segments, and menu items show that they are held down, darker in light mode and lighter in dark, and the icon button, the floating button, and an unchosen segment now answer the pointer.
- Cross a changing status line clause's old and new words in one place on one clock, so the place never stands empty between them
- Each motion has one owner: arrivals inside an arriving view, the launch crossing, menu checks, and a message image fade once, and dead reduced-motion copies are gone
- Every clause of the status line stops moving at enter, and separators between clauses that stay no longer blink or leap
- Every typed field in the ADE shares one look and answers the pointer, a pressed chip, link, or notice line now shows the press, and the focus ring no longer touches the words of a question's other answer.
- List rows fade on the clock of the space they open and close, with no rise inside the opening space
- Menus, notices, and other changing content cross their old and new content on one clock instead of arriving late
- Menus, popovers, and sheets open as their closing played backwards, so their glass rises with what they hold.
- Rename a title, an agent, or a project in place with one field that shows the keyboard ring only when the keyboard opened it, and draw the question card's Other line as an option
- The ADE defines the status breath and the work-in-progress sweep once in the shared motion stylesheet, so a wait's dot breathes by its own opacity keyframes on the compositor and the working line and a preparing image share one sweep
- The ADE motion check reads nested rules, attribute values, string keyframe names, and escapes as CSS resolves them, and fails on a stylesheet it cannot parse
- The ADE status line shows its state with one dot that stays, and the motion check reads keyframe stops as CSS does
- The design system catalog moves into its own package, `@lervo/catalog`, with its coverage test, its accessibility pass, and a new comparison with another revision; the ADE no longer builds or imports it.
- The session host tells the core process that replaced another when a turn that ran across the swap ends, so that agent's next work starts at once
- The sheet, the image viewer, and the menu open and close by one shared overlay motion, and the viewer's images cross in place.
- The status line dot turns amber only as Needs you comes in, not beside the words it replaces
- The status line's dot breathes by the shared breath and a closing menu's rows leave by the shared leave, so each loop and fade has one definition in the shared motion stylesheet
- The working label keeps its sweep while the status line changes what it says
- The working line stands one space.20 under whatever ends the conversation: tool lines, a reply, or a notice that waits or stops.
- The working line's opened list drops its count heading; the line above already names who works.
- Under an agent's last message of a turn, a quiet Next line shows the work records the turn named as its next steps, each opening its work; a turn that named none shows nothing, and work an agent gave itself names it once in the popover
- Views cross on one clock: the old view leaves as the new one arrives, and a copy still leaving restarts on the new view's clock
