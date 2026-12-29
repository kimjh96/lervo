// The motion rules check's status ring scenes (ADE motion, "Working status"), from
// `test/harness/motion/ring-scenes.tsx`: each change a ring makes, read for its cut, the strength it
// rests at and when, and the strength it leaves at.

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
  // pli_940d8c1b: the sidebar ring takes its breath off when its agent stops working, and WebKit
  // cuts its opacity to the new state in one frame unless a fade from the strength on screen covers
  // it. It changes state in the middle of its breath; a ring without that fade fails each scene wherever the change comes in the first 800 ms of its breath.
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
    // The ring stops in the middle of its breath and breathes again: it fades to whole, and the
    // breath starts from there. A breath that started with the fade would cut there.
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
    // strength beside it does: one that kept breathing as it went would hold near its strength and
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
];
