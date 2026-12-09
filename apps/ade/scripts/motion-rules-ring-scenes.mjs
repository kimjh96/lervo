// The motion rules check's status ring scenes (ADE motion, "Working status"), from
// `harness/motion/ring-scenes.tsx`: each change a ring makes, read for its cut, the strength it
// rests at and when, the strength it leaves at, and whether it breathes in step with another.

import { REPOSITORY_ROOT } from "./interface-sources.mjs";
import { readTokensSync } from "./token-file.mjs";

const MOTION = readTokensSync(REPOSITORY_ROOT, "motion rules scenes").motion;
const ms = (token) => Number.parseFloat(MOTION.duration[token].$value);

/** The strength a ring rests at while only work its agent left runs, `motion.breathe.minOpacity`. */
const BACKGROUND = MOTION.breathe.minOpacity.$value;

/**
 * When a ring that changes at `at` over the `token` duration must stand at its new strength: two
 * frames after its motion ends, so a motion slower than its token fails.
 */
const settled = (at, token) => at + ms(token) + 2 * 16;

/** The ring scenes, in the shape of `SCENES`. */
export const RING_SCENES = [
  // pli_940d8c1b: the sidebar ring took its breath off when its agent stopped working, and WebKit
  // cut its opacity to the new state in one frame. It changes state in the middle of its breath;
  // that ring fails each scene wherever the change comes in the first 800 ms of its breath.
  ...[
    ["attention", 1, 1, "enter"],
    ["background", 2, BACKGROUND, "enter"],
    ["hidden", 3, 0, "leave"],
  ].map(([to, state, strength, token]) => ({
    name: "ring",
    label: `ring-to-${to}`,
    events: [[600, state]],
    until: 1000,
    reading: { marks: { ring: "[data-tone]::after" } },
    continuous: ["ring"],
    rests: [{ value: "ring", from: 600, to: strength, by: settled(600, token) }],
    rules: [3],
  })),
  {
    // The ring stops in the middle of its breath and starts again from there: its breath rests at
    // the strength it reached, so the return reads a wave that is not at its start. A ring that set
    // its depth at once on its return would cut there, which a ring that never breathed hides.
    name: "ring",
    label: "ring-back-to-working",
    events: [
      [600, 2],
      [1400, 0],
    ],
    until: 1800,
    reading: { marks: { ring: "[data-tone]::after" } },
    continuous: ["ring"],
    rests: [{ value: "ring", from: 600, until: 1400, to: BACKGROUND, by: settled(600, "enter") }],
    rules: [3],
  },
  {
    // A ring that went comes back over `enter`: one that showed at once would cut from nothing to
    // its breath in a frame (Orin, 2026-12-07).
    name: "ring",
    label: "ring-comes-back",
    events: [
      [600, 3],
      [1000, 0],
    ],
    until: 1400,
    reading: { marks: { ring: "[data-tone]::after" } },
    continuous: ["ring"],
    rests: [{ value: "ring", from: 600, until: 1000, to: 0, by: settled(600, "leave") }],
    rules: [3],
  },
  ...[
    // A working ring goes in the middle of its breath at the strength it had, as a ring at full
    // strength beside it does: one that moved its depth as it went would hold near its strength and
    // fall late (Orin, 2026-12-07).
    ["ring-leaves-as-it-was", 0],
    // A ring left in the background goes from its faint strength the same way: one that took its
    // strength back as it went would brighten while it fades (Orin, 2026-12-07).
    ["ring-leaves-from-the-background", 2],
  ].map(([label, start]) => ({
    name: "rings",
    label,
    start,
    events: [[600, 1]],
    until: 1000,
    reading: {
      marks: {
        ring: '[data-mark="breathing"] [data-tone]::after',
        whole: '[data-mark="whole"] [data-tone]::after',
      },
    },
    beside: ["whole"],
    continuous: ["ring"],
    rests: [
      { value: "ring", from: 600, to: 0, by: settled(600, "leave") },
      { value: "whole", from: 600, to: 0, by: settled(600, "leave") },
    ],
    leavesAs: { value: "ring", as: "whole", from: 600 },
    rules: [3],
  })),
  {
    // A ring that starts working while another breathes takes up the breath the other is in, so
    // every breath on the screen keeps one phase; on a clock of its own it breathed apart from the
    // first by as long as it waited (Mira, pli_673a6e24).
    name: "rings-in-step",
    label: "rings-breathe-in-step",
    events: [[700, 1]],
    until: 2000,
    reading: {
      marks: {
        first: '[data-mark="first"] [data-tone]::after',
        late: '[data-mark="late"] [data-tone]::after',
      },
    },
    beside: ["first"],
    inStep: { value: "late", with: "first", from: settled(700, "enter") },
    rules: [3],
  },
  {
    // Two rings above a breathing one start working in one change. Each one's breath already runs
    // while its play is pending, at the time it rested at, so a ring that took the first running
    // breath in tree order took the other's and both breathed apart from the third (Bora,
    // pli_e2774af5).
    name: "rings-start-together",
    label: "rings-start-together-in-step",
    events: [[700, 1]],
    until: 2000,
    reading: {
      marks: {
        one: '[data-mark="one"] [data-tone]::after',
        two: '[data-mark="two"] [data-tone]::after',
        first: '[data-mark="first"] [data-tone]::after',
      },
    },
    // Each ring is a place of its own: rule 3 reads "one", and the other two stand beside it.
    beside: ["two", "first"],
    inStep: ["one", "two"].map((value) => ({
      value,
      with: "first",
      from: settled(700, "enter"),
    })),
    rules: [3],
  },
  {
    // A ring drawn already working, as a new agent's row is, takes up the breath on the screen
    // from its first frame rather than starting one of its own.
    name: "ring-mounts-in-step",
    label: "ring-mounts-in-step",
    events: [[700, 1]],
    until: 2000,
    reading: {
      marks: {
        first: '[data-mark="first"] [data-tone]::after',
        late: '[data-mark="late"] [data-tone]::after',
      },
    },
    beside: ["first"],
    inStep: { value: "late", with: "first", from: settled(700, "enter") },
    rules: [3],
  },
];
