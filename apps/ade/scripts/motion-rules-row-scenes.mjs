// The motion rules check's row scenes (ADE motion, "Space" and "Coming and going"): a sidebar
// row's marks, an agent in the working line's opened list, and a conversation row, each arriving,
// leaving, or coming back while it leaves, read for the space it opens and closes and for the fade
// that turns on that space's clock.

/** The row scenes, in the shape of `SCENES`. */
export const ROW_SCENES = [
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
    // The row's agent starts and stops before a frame paints: its mark closes from the opening's
    // first width, 0, and must stay shut instead of laying out empty at full width until it
    // unmounts, then shutting in one frame (Mira, pli_a17f07ea).
    name: "sidebar-marks",
    label: "sidebar-marks-blink",
    events: [
      [0, 1],
      [0, 0],
    ],
    until: 400,
    probes: ["signs.w", "pin.x"],
    rules: [4],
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
];
