// The motion rules check's scenes of places held inside places (ADE motion, rule 3), from
// `test/harness/motion/held-scenes.tsx`: what a place inside another shows as its holder arrives,
// leaves, and comes back.

/** The held scenes, in the shape of `SCENES`. */
export const HELD_SCENES = [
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
    // A row still arriving as its room leaves, restarts that leaving and returns ends level with
    // its room, its space open. The row rose when this scene was written for pli_65b9760e; it now
    // only opens its space, so packages/ui/test/leaving-held.test.ts guards the values given back.
    name: "row-returns-mid-arrival",
    events: [
      [0, 1],
      [16, 2],
      [32, 3],
      [80, 4],
    ],
    until: 600,
    // A row opens its space as it arrives, so one that stayed part open ends shorter than its button.
    reading: {
      values: ["lervo", "Saved", "Restarted"],
      elements: { room: "ul", row: "li", button: "li button" },
    },
    rests: [
      ["row.y", "room.y"],
      ["row.h", "button.h"],
    ],
    rules: [4],
  },
];
