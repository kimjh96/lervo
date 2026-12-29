// The motion rules check's row scenes (ADE motion, "Space" and "Coming and going"): a sidebar
// row's marks, a group of marks in its ring, an agent in the working line's opened list, and a
// conversation row, each arriving, leaving, or coming back while it leaves, read for the space it
// opens and closes and for the fade that turns on that space's clock.

import { REPOSITORY_ROOT } from "./interface-sources.mjs";
import { readTokensSync } from "./token-file.mjs";

/** Each mark's place in a group of marks: the ring holds the group, which holds the places. */
const GROUP_MARKS = "[data-tone] > span > span";

const TOKENS = readTokensSync(REPOSITORY_ROOT, "motion rules scenes");
const px = (token) => Number.parseFloat(token.$value);

/**
 * Where a mark's cut rests while the next mark of its group overlaps it: that mark's radius and its
 * strong border, `--mark-cut` in `MarkStack.module.css`.
 */
const CUT = px(TOKENS.size.mark.sm) / 2 + px(TOKENS.border.width.strong);

/** The pin at a row's end, and the group of signs that holds its place. */
const PIN = '[role="img"][aria-label="Pinned"]';
const SIGNS = {
  elements: { signs: `span:has(> span > ${PIN}, > span > span > ${PIN})`, pin: PIN },
};

/** The row scenes, in the shape of `SCENES`. */
export const ROW_SCENES = [
  {
    // Audit 7: the signs' gap opens in one frame when a row's first agent starts working.
    name: "sidebar-marks",
    events: [[0, 1]],
    until: 400,
    reading: SIGNS,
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
    reading: SIGNS,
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
    reading: SIGNS,
    probes: ["signs.w", "pin.x"],
    rules: [4],
  },
  {
    // A third agent joins a group of two marks: the cut in the second mark, where the third
    // overlaps it, opened in one frame (pli_5b07fe70). It opens as the third mark fades in.
    name: "mark-group",
    label: "mark-group-join",
    events: [[0, 1]],
    until: 400,
    reading: { cuts: { cut: GROUP_MARKS } },
    probes: ["cut1.w", "group.w"],
    follows: [["cut1.w", "group.w"]],
    settles: [["cut1.w", CUT]],
    rules: [4],
  },
  {
    // The third agent leaves: the cut closes as its mark fades out.
    name: "mark-group",
    label: "mark-group-leave",
    start: 1,
    events: [[0, 0]],
    until: 400,
    reading: { cuts: { cut: GROUP_MARKS } },
    probes: ["cut1.w", "group.w"],
    follows: [["cut1.w", "group.w"]],
    settles: [["cut1.w", 0]],
    rules: [4],
  },
  {
    // The third agent leaves and joins again while its mark fades out: the cut opens again from
    // where it is.
    name: "mark-group",
    label: "mark-group-return",
    start: 1,
    events: [
      [0, 0],
      [96, 1],
    ],
    until: 600,
    reading: { cuts: { cut: GROUP_MARKS } },
    probes: ["cut1.w", "group.w"],
    follows: [["cut1.w", "group.w"]],
    settles: [["cut1.w", CUT]],
    rules: [4],
  },
  {
    // The third agent leaves, its mark is gone, and it joins again: it opens its place and fades
    // in as any later arrival does. The group kept the agents it first showed, so this one came
    // back whole at full width in one frame (pli_171c0b9e).
    name: "mark-group",
    label: "mark-group-comeback",
    start: 1,
    events: [
      [0, 0],
      [600, 1],
    ],
    until: 1000,
    probes: ["group.w"],
    rules: [4],
  },
  {
    // A fourth agent joins three: the last place's mark and the count cross in that place, on one
    // clock, and the group keeps its width (mockup ade-dot-and-overflow, option C).
    name: "mark-count",
    label: "mark-count-shows",
    events: [[0, 1]],
    until: 400,
    reading: { values: ["C", "+2"] },
    crosses: true,
    probes: ["group.w"],
    rules: [3, 4],
  },
  {
    // A fifth agent joins: the new number crosses the old one.
    name: "mark-count",
    label: "mark-count-changes",
    start: 1,
    events: [[0, 2]],
    until: 400,
    reading: { values: ["+2", "+3"] },
    crosses: true,
    probes: ["group.w"],
    rules: [3, 4],
  },
  {
    // Back to three: the count crosses back to the mark it covered.
    name: "mark-count",
    label: "mark-count-hides",
    start: 2,
    events: [[0, 0]],
    until: 400,
    reading: { values: ["+3", "C"] },
    crosses: true,
    probes: ["group.w"],
    rules: [3, 4],
  },
  {
    // Ada goes on in the background while Ben still works, so Ben comes first: Ada leaves her
    // place and arrives after Ben, and Ben slides into the front instead of swapping with her in
    // one frame (pli_171c0b9e). Ben's letter is the mark of color 3.
    name: "mark-order",
    events: [[0, 1]],
    until: 400,
    reading: { elements: { ben: '[data-color="3"]' } },
    probes: ["ben.x"],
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
