// The motion rules check's scenes of the window's sidebar (ADE motion, "Space"), from
// `test/harness/motion/sidebar-scenes.tsx`: the edge the main area stands at, as the sidebar folds,
// opens, and turns around on the way.

const EDGE = {
  name: "sidebar-fold",
  reading: { elements: { sidebar: "nav", main: "main" } },
  probes: ["sidebar.w", "main.x"],
  rules: [4],
};

/**
 * When a change of mind comes, in ms after the change before it: once the edge has gone far enough
 * for one frame's step to be less than half of it (rule 4), midway, and near its end.
 */
const TURNS = [80, 112, 152];

/** The sidebar's scenes, in the shape of `SCENES`. */
export const SIDEBAR_SCENES = [
  { ...EDGE, label: "sidebar-folds", events: [[0, 1]], until: 400, once: true },
  { ...EDGE, label: "sidebar-opens", start: 1, events: [[0, 0]], until: 400, once: true },
  ...TURNS.flatMap((at) => [
    {
      // pli_bbeb89ff: opened again while it folded, its edge jumped to nothing and began anew.
      ...EDGE,
      label: `sidebar-opens-again-${at}`,
      events: [
        [0, 1],
        [at, 0],
      ],
      until: 600,
    },
    {
      ...EDGE,
      label: `sidebar-folds-again-${at}`,
      start: 1,
      events: [
        [0, 0],
        [at, 1],
      ],
      until: 600,
    },
  ]),
];
