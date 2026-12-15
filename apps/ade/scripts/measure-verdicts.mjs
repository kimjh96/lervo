// The interface harness's judgement (ADE performance, "Measurement"; roadmap S1.6b): the budgets
// the scenarios measure, and each scenario's figures held against them. `measure-webview.mjs`
// runs the scenarios and prints these verdicts beside their results.

const FRAME_MS = 1000 / 60;
const PACE_MS = 120;

/**
 * The budgets of `docs/foundation/ade-convention/performance.md` that the scenarios measure, and
 * the motion specification's pace. Each is a maximum.
 */
const budgets = {
  coldStartMs: 500,
  // With no text field focused; a focused field's caret redraws the window.
  idleVisibleCpuPercent: 0.5,
  idleFocusedChanges: 0,
  idleHiddenCpuPercent: 0.1,
  firstPaintMs: 100,
  frameMaxMs: 50,
  deltaToPageP95Ms: 33,
  deltaToScreenP95Ms: 33 + PACE_MS,
  trailMaxMs: Math.round(PACE_MS + FRAME_MS),
  // The next frame: within one and a half frame intervals, since a missed frame reads two.
  echoP95Ms: Math.round(1.5 * FRAME_MS),
  // At the end: the scroll moves in whole pixels and the list is drawn past its end in fractions.
  atEndPx: 1,
};

/** An idle result, only when its window was in front and the expected element held focus. */
function idleResult(by, scenario, focused) {
  const result = by[scenario];
  return result?.windowFocused === true && result.focused === focused ? result : undefined;
}

/** The sum of two figures, or unknown when either is: a missing figure never counts as zero. */
function sum(first, second) {
  return typeof first === "number" && typeof second === "number" ? first + second : undefined;
}

/** A distance either side of a point as its size, or unknown when it is. */
function absolute(value) {
  return typeof value === "number" ? Math.abs(value) : undefined;
}

/** Each budget's measure, the value the scenarios found, and whether it stayed within. */
export function verdicts(results) {
  const by = Object.fromEntries(results.map((result) => [result.scenario, result]));
  const focusedIdle = idleResult(by, "idle-visible", "textarea");
  const checks = [
    ["Cold start to the start screen", by["cold-start"]?.coldStartMs, budgets.coldStartMs],
    [
      "UI CPU, idle, window visible, no field focused (%)",
      idleResult(by, "idle-unfocused", "body")?.cpuPercent,
      budgets.idleVisibleCpuPercent,
    ],
    [
      "Idle with the input card focused: DOM changes and running animations",
      focusedIdle && focusedIdle.domChangesIn10s + focusedIdle.runningAnimations,
      budgets.idleFocusedChanges,
    ],
    [
      "UI CPU, idle, window hidden (%)",
      by["idle-hidden"]?.cpuPercent,
      budgets.idleHiddenCpuPercent,
    ],
    ["First paint of 100,000 items", by.conversation?.firstPaintMs, budgets.firstPaintMs],
    ["Longest frame while scrolling", by.conversation?.frameMaxMs, budgets.frameMaxMs],
    // The header, the log, and the reply card stand in the window, the log scrolls, and the card
    // takes typing; each miss counts once (`src/platform/measure/layout.ts`).
    [
      "Long conversation out of place, light (misses)",
      by["long-conversation-light"]?.problemCount,
      0,
    ],
    [
      "Long conversation out of place, dark (misses)",
      by["long-conversation-dark"]?.problemCount,
      0,
    ],
    // A row the reader holds moves only by the scroll while earlier pages land above it and later
    // ones below it, under a slow wheel and a quick one; each step it moved by anything else
    // counts once (`src/platform/measure/earlier.ts`).
    [
      "Rows jumping under a reader of earlier pages, light (steps)",
      by["earlier-pages-light"]?.strayCount,
      0,
    ],
    [
      "Rows jumping under a reader of earlier pages, dark (steps)",
      by["earlier-pages-dark"]?.strayCount,
      0,
    ],
    // The same held row while Page Up and Page Down move through those pages, resting on each.
    [
      "Rows jumping under a reader paging with keys, light (steps)",
      by["page-keys-light"]?.strayCount,
      0,
    ],
    [
      "Rows jumping under a reader paging with keys, dark (steps)",
      by["page-keys-dark"]?.strayCount,
      0,
    ],
    // A reader a few notches above the live end, resting and then reading slowly up, while a
    // reply streams below them (`src/platform/measure/streaming-below.ts`).
    [
      "Rows jumping above a reply streaming below, light (steps)",
      by["streaming-below-light"]?.strayCount,
      0,
    ],
    [
      "Rows jumping above a reply streaming below, dark (steps)",
      by["streaming-below-dark"]?.strayCount,
      0,
    ],
    // A reader reading slowly up from just above the live end, the hand never resting, while a
    // reply streams below them: only the room takes the reply's growth there, and no scroll is
    // written under the moving hand (`src/platform/measure/streaming-below.ts`).
    ...["light", "dark"].flatMap((theme) => [
      [
        `Rows jumping above a reply streaming near the end, ${theme} (steps)`,
        by[`streaming-near-end-${theme}`]?.strayCount,
        0,
      ],
      [
        `Scroll writes under a moving hand near the end, ${theme}`,
        by[`streaming-near-end-${theme}`]?.movingWrites,
        0,
      ],
    ]),
    // A reader holding the scroll bar and dragging it up through earlier pages and back down while
    // a reply streams: no row moves but by the drag, and the list writes no scroll under the held
    // bar (`src/platform/measure/drag-busy.ts`).
    ...["light", "dark"].flatMap((theme) => [
      [
        `Rows jumping under a dragged scroll bar on a busy page, ${theme} (steps)`,
        by[`drag-busy-${theme}`]?.strayCount,
        0,
      ],
      [
        `Scroll writes under a dragged scroll bar on a busy page, ${theme}`,
        by[`drag-busy-${theme}`]?.movingWrites,
        0,
      ],
    ]),
    // A reader near the live end while the last row grows outside any commit, so the list draws
    // past its end: no row moves but by the reader, no scroll is written under the moving hand, and
    // a read down and "Jump to latest" both reach the end those rows make
    // (`src/platform/measure/past-end.ts`).
    ...["light", "dark"].flatMap((theme) => [
      [
        `Rows jumping above a row growing past the end, ${theme} (steps)`,
        by[`past-end-${theme}`]?.upStrayCount,
        0,
      ],
      [
        `Scroll writes under a moving hand past the end, ${theme}`,
        sum(by[`past-end-${theme}`]?.upMovingWrites, by[`past-end-${theme}`]?.endMovingWrites),
        0,
      ],
      [
        `Distance a read down stops short of the end drawn past it, ${theme} (px)`,
        by[`past-end-${theme}`]?.endFromEndPx,
        budgets.atEndPx,
      ],
      [
        `Distance "Jump to latest" lands from the end drawn past it, ${theme} (px)`,
        absolute(by[`past-end-${theme}`]?.jumpFromEndPx),
        budgets.atEndPx,
      ],
    ]),
    ["Streamed delta to the page, p95", by.streaming?.deltaToPageP95Ms, budgets.deltaToPageP95Ms],
    ["Streamed delta to screen, p95", by.streaming?.deltaToScreenP95Ms, budgets.deltaToScreenP95Ms],
    ["Streamed text trailing its arrival, max", by.streaming?.trailMaxMs, budgets.trailMaxMs],
    ["Keystroke to echo, p95 (page events)", by.keystroke?.echoP95Ms, budgets.echoP95Ms],
  ];
  return checks.map(([measure, value, budget]) => ({
    measure,
    value: value ?? null,
    budget,
    within: typeof value === "number" ? value <= budget : null,
  }));
}

/** Figures with no budget that explain the idle ones: the caret's cost and the material's share. */
export function comparisons(results) {
  const by = Object.fromEntries(results.map((result) => [result.scenario, result]));
  const cpu = (scenario) => idleResult(by, scenario, "textarea")?.cpuPercent ?? null;
  return {
    focusedStartScreenCpuPercent: cpu("idle-visible"),
    loneFieldCpuPercent: cpu("idle-lone-field"),
    loneFieldOpaqueCpuPercent: cpu("idle-lone-field-opaque"),
  };
}
