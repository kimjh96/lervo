// The scenes of the motion rules check (ADE motion, "The six motion rules"). Each names a scene of
// `harness/motion`, the state it settles in, its changes as `[ms, state]`, how long it plays, what
// the page reads, and the rules it holds to. A scene that `crosses` shows one of its values in
// every state, so under rule 3 their opacities sum to 1 in every frame. Audit items are the rows of
// ADE motion's audit.

import { RING_SCENES } from "./motion-rules-ring-scenes.mjs";

/**
 * The scenes, each with the state it settles in, its changes as `[ms, state]`, how long it plays,
 * what the page reads, and the rules it holds to.
 */
export const SCENES = [
  {
    // Audit 5: two words cross in one place.
    name: "swap",
    events: [[0, 1]],
    until: 400,
    reading: { values: ["Saving the file", "Saved"] },
    crosses: true,
    rules: [3],
  },
  {
    // Audit 25: content that arrived after old content left kept its arrival's delay, so when the
    // person changed it back, it stayed whole that long before it left.
    name: "swap-back",
    events: [
      [0, 1],
      [400, 2],
    ],
    until: 800,
    reading: { values: ["Stop", "Send"] },
    answers: { value: "Send", at: 400 },
    crosses: true,
    rules: [3],
  },
  {
    // The person changes their mind while the change still crosses: what left turns back from
    // where it is, and what arrived leaves, on one new clock (ADE motion, rule 3).
    name: "swap-back",
    label: "swap-turn",
    events: [
      [0, 1],
      [96, 2],
    ],
    until: 600,
    reading: { values: ["Stop", "Send"] },
    crosses: true,
    rules: [3],
  },
  {
    // Audit 1: an arrival cut off by its leaving flashes whole.
    name: "interrupt",
    events: [
      [0, 1],
      [64, 0],
    ],
    until: 400,
    reading: { values: ["Restarted"] },
    interrupted: { value: "Restarted", at: 64 },
    rules: [3],
  },
  {
    // Audit 1 and 2: a burst of changes shows each value in turn, each starting whole.
    name: "rapid",
    events: [
      [0, 1],
      [48, 2],
      [96, 3],
    ],
    until: 600,
    reading: { values: ["Reading files", "Running tests", "Checking types", "Waiting for review"] },
    passing: ["Running tests", "Checking types"],
    crosses: true,
    rules: [1, 3],
  },
  {
    // Audit 3 and 18: a result leaves before anyone could read it.
    name: "dwell",
    events: [
      [0, 1],
      [304, 2],
    ],
    until: 1200,
    reading: { values: ["Restarted", "Connecting"] },
    seen: "Restarted",
    rules: [2],
  },
  {
    // Audit 2: the working line restarted its crossfade on every change of the agent's activity.
    name: "activity",
    events: [
      [0, 1],
      [48, 2],
      [96, 3],
    ],
    until: 600,
    reading: {
      values: ["Read is running", "Bash is running", "Grep is running", "Writing a reply"],
    },
    passing: ["Bash is running", "Grep is running"],
    crosses: true,
    rules: [1, 3],
  },
  {
    // pli_6dc4234e, on the status line's clauses (owner, 2026-12-06): the last clause leaves with
    // the separator before it, which belongs to it.
    name: "clauses-last-leaves",
    events: [[0, 1]],
    until: 600,
    reading: {
      names: ["Ben", "Cleo", "Ada"],
      separator: ",",
    },
    rules: [6],
  },
  {
    // pli_6dc4234e, on the status line's clauses: the first clause leaves, and the clause after it
    // drops its separator, since none stands before it now.
    name: "clauses-first-leaves",
    events: [[0, 1]],
    until: 600,
    reading: {
      names: ["Ben", "Cleo", "Ada"],
      separator: ",",
    },
    rules: [6],
  },
  {
    // pli_6dc4234e, on the status line's clauses: a clause in the middle leaves with its own
    // separator.
    name: "clauses-middle-leaves",
    events: [[0, 1]],
    until: 600,
    reading: {
      names: ["Ben", "Cleo", "Ada"],
      separator: ",",
    },
    rules: [6],
  },
  {
    // Audit 4 and 5: views that change quickly cross, and a cut-off arrival leaves from whole.
    name: "views",
    events: [
      [0, 1],
      [48, 2],
    ],
    until: 600,
    reading: { values: ["Fix the flaky test", "Ship the release", "Read the logs"] },
    interrupted: { value: "Ship the release", at: 48 },
    passing: ["Ship the release"],
    crosses: true,
    rules: [1, 3],
  },
  {
    // Audit 7: the signs' gap opens in one frame when a row's first agent starts working.
    name: "sidebar-marks",
    events: [[0, 1]],
    until: 400,
    probes: ["signs.w", "pin.x"],
    rules: [4],
  },
  {
    // Audit 7: the gap closes in one frame when the row's last agent stops.
    name: "sidebar-marks",
    label: "sidebar-marks-leave",
    start: 1,
    events: [[0, 0]],
    until: 400,
    probes: ["signs.w", "pin.x"],
    rules: [4],
  },
  {
    // Audit 7: the row's last agent stops and starts again while the marks' space closes; the
    // space and the gap beside it open again from where they are.
    name: "sidebar-marks",
    label: "sidebar-marks-return",
    start: 1,
    events: [
      [0, 0],
      [96, 1],
    ],
    until: 600,
    probes: ["signs.w", "pin.x"],
    rules: [4],
  },
  {
    // Audit 8: the card's top padding jumps when its first attachment arrives.
    name: "first-attachment",
    events: [[0, 1]],
    until: 400,
    probes: ["card.h"],
    rules: [4],
  },
  {
    // Audit 24: the reply card's button opened its own space as the first letter came and closed it
    // as the last left, so the field narrowed and its text reflowed (pli_3573d6f3). The probes are
    // the field's own box, which both versions draw.
    name: "reply-first-letter",
    events: [
      [0, 1],
      [400, 2],
    ],
    until: 800,
    reading: { elements: { field: "textarea" }, values: ["What should Lervo do?"] },
    probes: ["field.x", "field.w"],
    held: ["field.x", "field.w"],
    // Audit 26: the cleared field's placeholder faded in again over `enter` (pli_8fb50d30).
    atOnce: { value: "What should Lervo do?", at: 400 },
    rules: [3, 4],
  },
  {
    // Audit 25: during a turn, a letter turns the reply card's stop into send and deleting it turns
    // it back. The icon sat half a pixel above the circle's middle on WebKit's button padding, and
    // the change back to stop waited for the arrow's dwell (pli_0c90936b). The probes are the
    // button and the first icon in it, the leaving one while two show; both versions draw them.
    name: "reply-stop-swap",
    events: [
      [0, 1],
      [400, 2],
    ],
    until: 800,
    reading: {
      elements: { button: "button", icon: "button svg" },
      marks: { icon: "button svg", send: "button svg:has(path)", stop: "button svg:has(rect)" },
    },
    probes: ["button.x", "button.y"],
    centered: [["icon", "button"]],
    // The icon is the button's state, so it changes in one frame, as the owner confirmed in the
    // composer button mockup (2026-12-06): a crossfade left the circle empty between the icons.
    steady: ["icon"],
    // Each icon is whole in the frame after the letter that brings it: a dwell kept send on the
    // empty field until 1200 ms (Orin, pli_afbd35e4).
    atOnce: [
      { value: "send", at: 0 },
      { value: "stop", at: 400 },
    ],
    rules: [3, 4],
  },
  {
    // Audit 12: a tool line's status and count change in one frame. The probe is the box of what
    // the line says: the place that holds the words, or, where no place does, the words' own
    // element. It moves under rule 4; the painted words step once, unseen, between the old words
    // and the new, which rule 3 requires, so their extent is not the probe.
    name: "tool-finishes",
    events: [[0, 1]],
    until: 400,
    reading: {
      values: ["is running", "3 calls"],
      elements: {
        said: "span:has(> [data-layer] > [data-status]), :not([data-layer]) > [data-status]",
      },
    },
    probes: ["said.w"],
    rules: [3, 4],
  },
  {
    // Audit 10: the profile paints once; a section that arrives with later data opens its space
    // (rule 4) instead of dropping in.
    name: "profile-late-section",
    events: [
      [0, 1],
      [96, 2],
    ],
    mount: 0,
    until: 600,
    probes: ["profile.h"],
    rules: [4, 5],
  },
  {
    // Audit 22: an unsure message whose words overflow paints its caret, and the line as the caret's
    // button, from the first paint; a resize observer alone would report only after it. The
    // probes are the caret and the words' paragraph, not the words' lines, which break where the
    // platform's fonts do. The caret is the `DisclosureCaret` inside the notice's button, which
    // marks where it points while closed; the severity icon beside its sentence is another `svg`,
    // which a bare `svg` would read instead.
    // The caret sits at any depth inside the button, so a line button that wraps its words keeps
    // the reading.
    name: "unsure-first-paint",
    events: [[0, 1]],
    mount: 0,
    until: 400,
    reading: {
      elements: { caret: "[aria-expanded] [data-closed] svg", message: "p[data-folded]" },
    },
    probes: ["caret.w", "message.y", "message.h"],
    rules: [5],
  },
  {
    // Audit 6: the working line painted its widest stage, then crossfaded to the stage that fits.
    // In a row too narrow for the names, "Ben" shows only in the form that names who works, and
    // "3 working" only in the form that counts them; the line paints the second at once.
    name: "working-line-first-paint",
    events: [[0, 1]],
    mount: 0,
    until: 400,
    reading: { values: ["Ben", "3 working"] },
    probes: ["text.w", "text.h"],
    rules: [3, 5],
  },
  {
    // Audit 9: a wait replaces a control and shows nothing for \`motion.duration.wait\`; the place
    // keeps the control's width until the words show, then moves to theirs, instead of closing and
    // opening again 300 ms later.
    name: "wait-replaces",
    events: [[0, 1]],
    until: 800,
    reading: { values: ["Remove this conversation", "Removing"] },
    probes: ["slot.w"],
    once: true,
    rules: [3, 4],
  },
  {
    // Audit 11: a second agent joins the working line's opened list, and the divider between the
    // lead and the rest comes with it; the list grows instead of jumping.
    name: "agent-list",
    events: [[0, 1]],
    until: 400,
    reading: { elements: { list: "[role=region]" } },
    probes: ["list.h"],
    once: true,
    rules: [4],
  },
  {
    // Audit 11: the agent leaves, and the divider with it; the list shrinks instead of jumping.
    name: "agent-list",
    label: "agent-list-leave",
    start: 1,
    events: [[0, 0]],
    until: 400,
    reading: { elements: { list: "[role=region]" } },
    probes: ["list.h"],
    once: true,
    rules: [4],
  },
  {
    // The agent comes back 112 ms into its leaving: its row turns around from where its fade was,
    // on the clock its space reopens on (Orin, pli_81911251).
    name: "agent-list",
    label: "agent-list-return",
    start: 1,
    events: [
      [0, 0],
      [112, 1],
    ],
    until: 400,
    reading: { values: ["Ben"], elements: { list: "[role=region]" } },
    probes: ["list.h"],
    returns: { value: "Ben", at: 112, probe: "list.h" },
    rules: [3, 4],
  },
  {
    // The agent leaves 64 ms into its arrival and comes back 64 ms later: the opacity its cut-off
    // arrival had reached, which its leaving held, lets go as it turns around.
    name: "agent-list",
    label: "agent-list-return-arriving",
    events: [
      [0, 1],
      [64, 0],
      [128, 1],
    ],
    until: 480,
    reading: { values: ["Ben"], elements: { list: "[role=region]" } },
    probes: ["list.h"],
    returns: { value: "Ben", at: 128, probe: "list.h" },
    rules: [3, 4],
  },
  {
    // A conversation row that mounts without arriving, as one the virtual list scrolls into view,
    // shows whole at once; only a row that arrives while the person watches fades in.
    name: "conversation-row",
    events: [[0, 1]],
    until: 240,
    reading: { values: ["Earlier message"] },
    atOnce: { value: "Earlier message", at: 0 },
    rules: [3],
  },
  {
    // pli_7361879e: the project list's own `Presence` faded in again inside its arriving room, so
    // the list opened at the square of the room's opacity and closed at the room's. A place that
    // arrives with its holder shows the holder's opacity in every frame, opening and closing.
    name: "nested-arrival",
    events: [
      [0, 1],
      [400, 2],
    ],
    until: 800,
    reading: { values: ["Projects", "lervo"] },
    together: ["Projects", "lervo"],
    rules: [3],
  },
  {
    // pli_31daa156: a message's image that finished reading while its view arrived faded in on its
    // own clock inside the view's fade, at 0.191 where the view's words showed 0.493. Content that
    // comes to an empty place while its holder arrives shows the holder's opacity from its frame on.
    name: "late-arrival-in-holder",
    events: [
      [0, 1],
      [80, 2],
    ],
    until: 600,
    reading: { values: ["Projects", "lervo"] },
    together: ["Projects", "lervo"],
    joins: 80,
    rules: [3],
  },
  {
    // pli_7361879e: a place inside a view that arrives fades with the view, not again inside it.
    // A view waits for the old view to leave, so the place's own fade had mostly ended by then and
    // it trailed the view by at most 0.011; the scene keeps it on the view's clock.
    name: "nested-view-arrival",
    events: [[0, 1]],
    until: 800,
    reading: { values: ["Fix the flaky test", "Ship the release", "lervo"] },
    together: ["Ship the release", "lervo"],
    rules: [3],
  },
  {
    // The launch mark crosses with the frame that replaces it, on one clock over enter. The mark
    // once left over leave while the frame waited half of that to arrive, so the window sank to
    // 0.315 between them (Orin, pli_31daa156).
    name: "launch",
    events: [[0, 1]],
    until: 400,
    reading: { values: ["Lervo", "Projects"] },
    crosses: true,
    rules: [3],
  },
  ...RING_SCENES,
];
