// The motion rules check's status ring scenes (ADE motion, "Working status"), from
// `harness/motion/ring-scenes.tsx`: each change a ring makes, read for its cut, the strength it
// rests at and when, and the strength it leaves at.

import { REPOSITORY_ROOT } from "./interface-sources.mjs";
import { readTokensSync } from "./token-file.mjs";

const MOTION = readTokensSync(REPOSITORY_ROOT, "motion rules scenes").motion;
const ms = (token) => Number.parseFloat(MOTION.duration[token].$value);

/**
 * When a ring that changes at `at` over the `token` duration must stand at its new strength: two
 * frames after its motion ends, so a motion slower than its token fails.
 */
const settled = (at, token) => at + ms(token) + 2 * 16;

/** The part of a status ring that draws it, in layers. */
const RING = "[data-tone] > [aria-hidden]";

/** The ring scenes, in the shape of `SCENES`. */
export const RING_SCENES = [
  // pli_940d8c1b: the sidebar ring took its breath off when its agent stopped working, and WebKit
  // cut its opacity to the new state in one frame. It changes state in the middle of its breath;
  // that ring fails each scene wherever the change comes in the first 800 ms of its breath.
  ...[
    ["attention", 1, 1, "enter"],
    ["hidden", 2, 0, "leave"],
  ].map(([to, state, strength, token]) => ({
    name: "ring",
    label: `ring-to-${to}`,
    events: [[600, state]],
    until: 1000,
    reading: { layered: { ring: RING } },
    continuous: ["ring"],
    rests: [{ value: "ring", from: 600, to: strength, by: settled(600, token) }],
    rules: [3],
  })),
  {
    // The ring stops in the middle of its breath and starts again from there: its breath rests at
    // the strength it reached, so the return crosses to a breath that is not at its start. A ring that
    // went back to its breath at once would cut there, which a ring that never breathed hides.
    name: "ring",
    label: "ring-back-to-working",
    events: [
      [600, 1],
      [1400, 0],
    ],
    until: 1800,
    reading: { layered: { ring: RING } },
    continuous: ["ring"],
    rests: [{ value: "ring", from: 600, until: 1400, to: 1, by: settled(600, "enter") }],
    rules: [3],
  },
  {
    // A ring that went comes back over `enter`: one that showed at once would cut from nothing to
    // its breath in a frame (Orin, 2026-12-07).
    name: "ring",
    label: "ring-comes-back",
    events: [
      [600, 2],
      [1000, 0],
    ],
    until: 1400,
    reading: { layered: { ring: RING } },
    continuous: ["ring"],
    rests: [{ value: "ring", from: 600, until: 1000, to: 0, by: settled(600, "leave") }],
    rules: [3],
  },
  {
    // A working ring goes in the middle of its breath at the strength it had, as a ring at full
    // strength beside it does: one that moved its depth as it went would hold near its strength and
    // fall late (Orin, 2026-12-07).
    name: "rings",
    label: "ring-leaves-as-it-was",
    events: [[600, 1]],
    until: 1000,
    reading: {
      layered: {
        ring: `[data-mark="breathing"] ${RING}`,
        whole: `[data-mark="whole"] ${RING}`,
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
  },
];
