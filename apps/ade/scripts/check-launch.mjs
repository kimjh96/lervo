// The launch check (ADE motion, "Launch"; pli_64ef93d1). A launch whose first lists or agents come
// late must not push what already shows: on 0.27.33 the conversations slid 192 px as the agents
// opened above them, and the first run's welcome slid 114 px as the empty sidebar folded.
//
// This check builds `test/harness/launch`, which mounts the whole application on a core that answers
// when a scene says, opens it in a headless WebKit on the real clock, and reads where every row of
// the sidebar and the welcome stand in every frame. It names no width: it compares each element's
// places with its own first one.
//
//   PLAYWRIGHT_SKIP_BROWSER_GC=1 pnpm exec playwright-core install webkit
//   node scripts/check-launch.mjs
/* global document, getComputedStyle, requestAnimationFrame -- handed to the page */
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { buildPage, openServed, serve, webkit } from "./harness-page.mjs";

/** When the core answers in time: within the launch wait (`launchLimitMs`), near its end. */
const IN_TIME_MS = 900;
/** When a late answer comes: past the launch wait, on a slow machine too. */
const LATE_MS = 2_400;
/** Agents that come much later than the lists, within the limit of their ask (`listing.ts`). */
const MUCH_LATER_MS = 5_000;
/** The waits between the four tries of a refused list, and the most a busy machine may add. */
const TRIES_MS = 7_000;
const SLACK_MS = 1_500;
/** How long a scene is read after its last answer: past every arrival. */
const REST_MS = 700;
/** Places closer than this are the same place. */
const SAME_PX = 0.5;
/** Tab presses that pass every control of the first run, twice over. */
const TABS = 12;
/** A frame that took longer than two was held back by the machine. */
const HELD_FRAME_MS = 34;
/** The width the folded sidebar's own transparent edge keeps. */
const FOLDED_PX = 1;
/** A newer bundle under the running one, and what the sidebar's footer then says. */
const UPDATED = { running: "0.27.36", installed: "0.27.37" };
const FOOTER = ["Lervo updated", "Restart"];
/** The most a view rises as it arrives (ADE motion, principle 1). */
const RISE_PX = 4;

const PROJECT = "prj_1";
const COMMANDS = ["agents.list", "project.rename"];
const conversations = ["Fix the parser", "Write the guide", "Sort the list"];
const workspaces = conversations.map((title, index) => ({
  workspaceId: `wsp_${index}`,
  projectId: PROJECT,
  repositoryName: "lervo",
  branch: `work-${index}`,
  title,
  provider: "claude",
  conversationMode: "native",
  sessionId: `ses_${index}`,
  preparedAt: `2026-12-0${9 - index}T00:00:00.000Z`,
}));
const repositories = [{ projectId: PROJECT, name: "lervo" }];
/** The same list since the last launch: one conversation begun, the second one gone. */
const BEGUN = "Name the files";
const changedSince = [
  {
    ...workspaces[0],
    workspaceId: "wsp_begun",
    sessionId: "ses_begun",
    title: BEGUN,
    branch: "work-begun",
    preparedAt: "2026-12-10T00:00:00.000Z",
  },
  workspaces[0],
  workspaces[2],
];
const teamOf = (...names) => ({
  projectId: PROJECT,
  agents: names.map((name) => ({
    agentId: `agt_${name.toLowerCase()}`,
    displayName: name,
    roleId: "developer",
    roleName: "Developer",
    status: "active",
    origin: "team",
    revision: 1,
  })),
  roles: [],
});
const TEAM = ["Ada", "Bo", "Cy"];

const kept = { "lervo.lists": { format: 1, workspaces, repositories } };
const keptTeam = {
  ...kept,
  "lervo.teams": { format: 1, teams: { [PROJECT]: teamOf(...TEAM) } },
};
const core = (listsMs, agentsMs, team = teamOf(...TEAM)) => ({
  "workspace.list": { atMs: listsMs, result: { workspaces, commands: COMMANDS } },
  "repository.list": { atMs: listsMs, result: { repositories } },
  "agents.list": { atMs: agentsMs, ...(team === null ? {} : { result: team }) },
});

/** Reads, in every frame, where each named element in view stands, until `readMs`. */
const read = (page, readMs) =>
  page.evaluate(async (readMs) => {
    /** The strengths below whole of the element and what holds it. */
    const fadesOver = (element) => {
      const found = [];
      for (let at = element; at !== null; at = at.parentElement) {
        const opacity = Number(getComputedStyle(at).opacity);
        if (opacity < 1) found.push(opacity);
      }
      return found;
    };
    const seen = {};
    while (performance.now() < readMs) {
      await new Promise((done) => requestAnimationFrame(done));
      const at = performance.now();
      const sidebar = document.querySelector("nav");
      if (sidebar === null) continue;
      const width = sidebar.getBoundingClientRect().width;
      const named = [
        ...[...sidebar.querySelectorAll("button, h2, h3")].map((element) => [
          element.textContent.trim(),
          element,
        ]),
        ...[...sidebar.querySelectorAll('[role="status"]')]
          .filter((element) => element.textContent !== "")
          .map((element) => ["wait", element]),
        ...[...sidebar.querySelectorAll('[role="alert"]')]
          .filter((element) => element.textContent !== "")
          .map((element) => ["failure", element]),
        ...[...document.querySelectorAll("main h1")].map((element) => ["heading", element]),
      ];
      (seen.sidebar ??= []).push({ at, width, listed: sidebar.querySelector("button") !== null });
      for (const [name, element] of named) {
        const fades = fadesOver(element);
        if (name === "" || fades.includes(0)) continue;
        const { left, top, height } = element.getBoundingClientRect();
        if (height > 0) (seen[name] ??= []).push({ at, left, top, height, fades: fades.length });
      }
    }
    return seen;
  }, readMs);

const rowOf = (seen, name) => {
  const key = Object.keys(seen).find((text) => text.includes(name));
  assert.ok(key !== undefined, `"${name}" never showed: ${Object.keys(seen).join(" | ")}`);
  return seen[key];
};
const movedAlong = (places, side) =>
  Math.max(...places.map((place) => Math.abs(place[side] - places[0][side])));
const movedBy = (places) => Math.max(movedAlong(places, "left"), movedAlong(places, "top"));
/** Asserts that each named element stood in one place for as long as it showed. */
const stood = (seen, ...names) => {
  for (const name of names) {
    const moved = movedBy(rowOf(seen, name));
    assert.ok(moved < SAME_PX, `"${name}" moved ${moved.toFixed(1)} px`);
  }
};
/** Asserts that the words of the sidebar's footer never move sideways nor wrap anew. */
const footerKept = (seen) => {
  for (const name of FOOTER) {
    const places = rowOf(seen, name);
    for (const [what, moved] of [
      ["moved", movedAlong(places, "left")],
      ["changed its height", movedAlong(places, "height")],
    ])
      assert.ok(moved < SAME_PX, `"${name}" ${what} ${moved.toFixed(1)} px`);
  }
};
const cameAt = (seen, name) => rowOf(seen, name)[0].at;
/** Asserts that the named elements all showed from the same frame on. */
const together = (seen, ...names) => {
  const times = names.map((name) => cameAt(seen, name));
  assert.ok(
    Math.max(...times) === Math.min(...times),
    `not together: ${names.map((name, index) => `${name} ${times[index].toFixed(0)} ms`).join(", ")}`,
  );
  // Two fades inside each other would show their product, fainter than what stands beside it.
  for (const name of names)
    assert.ok(
      rowOf(seen, name).every(({ fades }) => fades <= 1),
      `"${name}" fades inside what fades`,
    );
};
/** Asserts that an element slid to its new place instead of taking it in one frame. */
const slid = (seen, name) => {
  const places = rowOf(seen, name);
  const way = movedAlong(places, "top");
  assert.ok(way > SAME_PX, `"${name}" never moved`);
  for (const [index, { at, top }] of places.slice(1).entries()) {
    const before = places[index];
    // A frame the machine held back shows more of the way.
    if (at - before.at > HELD_FRAME_MS) continue;
    const step = Math.abs(top - before.top);
    assert.ok(step < way / 2, `"${name}" jumped ${step.toFixed(1)} of ${way.toFixed(1)} px`);
  }
};
const ROWS = ["New work", ...TEAM, ...conversations];

/** Each scene: what the last launch kept, what the core answers, how long to read, what must hold. */
const SCENES = {
  "agents a little after the lists, within the launch wait, come with the first screen": {
    kept,
    answers: core(60, IN_TIME_MS),
    readMs: 2_300,
    holds: (seen) => {
      stood(seen, ...ROWS);
      together(seen, ...ROWS);
      assert.ok(seen.sidebar[0].listed, "the first screen came without its rows");
    },
  },
  "a team changed before the first screen shows is there from its first frame": {
    kept: keptTeam,
    answers: core(60, IN_TIME_MS, teamOf("Di", ...TEAM)),
    readMs: 2_300,
    holds: (seen) => {
      stood(seen, "Di", ...ROWS);
      together(seen, "Di", ...ROWS);
    },
  },
  "late lists meet the kept lists and team where they rest": {
    kept: keptTeam,
    answers: core(LATE_MS, LATE_MS + 100),
    holds: (seen) => {
      stood(seen, ...ROWS);
      together(seen, ...ROWS);
      assert.ok(cameAt(seen, "Ada") < LATE_MS, "the kept team waited for the core");
    },
  },
  "a team changed since the last launch moves only what changed": {
    kept: keptTeam,
    answers: core(LATE_MS, LATE_MS + 100, teamOf("Ada", "Di", "Cy", "Ed")),
    holds: (seen) => {
      stood(seen, "New work", "Ada");
      slid(seen, conversations[0]);
    },
  },
  "a conversation begun and one gone since the last launch move the rows between them": {
    kept: keptTeam,
    answers: {
      ...core(LATE_MS, LATE_MS + 100),
      "workspace.list": { atMs: LATE_MS, result: { workspaces: changedSince, commands: COMMANDS } },
    },
    holds: (seen) => {
      stood(seen, "New work", ...TEAM);
      assert.ok(cameAt(seen, BEGUN) >= LATE_MS, "the new row came before the core's list");
      slid(seen, conversations[0]);
      // The gone row's space closes on the clock on which the new row's opens.
      stood(seen, conversations[2]);
      assert.ok(
        rowOf(seen, conversations[1]).at(-1).at > LATE_MS,
        "the gone row left in one frame",
      );
    },
  },
  "conversations changed before the first screen shows stand from its first frame": {
    kept: keptTeam,
    answers: {
      ...core(60, IN_TIME_MS),
      "workspace.list": {
        atMs: IN_TIME_MS,
        result: { workspaces: changedSince, commands: COMMANDS },
      },
    },
    readMs: 2_300,
    holds: (seen) => {
      const rows = ["New work", ...TEAM, BEGUN, conversations[0], conversations[2]];
      stood(seen, ...rows);
      together(seen, ...rows);
    },
  },
  "kept lists without a team hold their rows until the agents come": {
    kept,
    answers: core(LATE_MS, LATE_MS + 100),
    holds: (seen) => {
      // The start screen never waits.
      assert.ok(cameAt(seen, "heading") < LATE_MS, "the start screen waited");
      stood(seen, "wait", ...ROWS);
      together(seen, ...ROWS);
      assert.ok(cameAt(seen, "New work") >= LATE_MS, "the rows did not wait");
    },
  },
  "with nothing kept, all rows appear together where they rest": {
    kept: {},
    answers: core(LATE_MS, LATE_MS + 300),
    holds: (seen) => {
      stood(seen, "wait", ...ROWS);
      together(seen, ...ROWS);
    },
  },
  "agents much later than the lists hold the conversations until they come": {
    kept,
    answers: core(60, MUCH_LATER_MS),
    holds: (seen) => {
      stood(seen, "wait", ...ROWS);
      together(seen, ...ROWS);
      assert.ok(cameAt(seen, "New work") >= MUCH_LATER_MS, "the rows did not wait");
    },
  },
  "refused agents show their failure and the conversations in one frame": {
    kept,
    answers: core(60, 60, null),
    readMs: TRIES_MS + SLACK_MS,
    holds: (seen) => {
      const rows = ["New work", "failure", ...conversations];
      stood(seen, ...rows);
      together(seen, ...rows);
      const came = cameAt(seen, "failure");
      assert.ok(came >= TRIES_MS && came < TRIES_MS + SLACK_MS, `the failure came at ${came} ms`);
    },
  },
  "a late first run shows its welcome in the middle while the sidebar closes": {
    kept: {},
    versions: UPDATED,
    answers: {
      "workspace.list": { atMs: LATE_MS, result: { workspaces: [], commands: COMMANDS } },
      "repository.list": { atMs: LATE_MS, result: { repositories: [] } },
    },
    holds: (seen) => {
      const heading = rowOf(seen, "heading");
      const sideways = movedAlong(heading, "left");
      assert.ok(sideways < SAME_PX, `the welcome moved ${sideways.toFixed(1)} px sideways`);
      const rise = movedAlong(heading, "top");
      assert.ok(rise < RISE_PX + SAME_PX, `the welcome rose ${rise.toFixed(1)} px`);
      const widths = seen.sidebar.map(({ width }) => width);
      const open = widths[0];
      assert.ok(widths.at(-1) <= FOLDED_PX, `the sidebar stayed, ${widths.at(-1)} px wide`);
      assert.ok(
        widths.some((width) => width > FOLDED_PX && width < open - FOLDED_PX),
        "the sidebar left in one frame",
      );
      assert.ok(
        !Object.keys(seen).some((name) => name.includes("New work")),
        "the empty sidebar showed its rows",
      );
      footerKept(seen);
    },
    after: async (page) => {
      // Past every control of the welcome and back round, no key stops in the folded sidebar. WebKit
      // steps through buttons with Option held; Tab alone does it with macOS's keyboard navigation on.
      const reached = [];
      for (let press = 0; press < TABS; press += 1) {
        await page.keyboard.press("Alt+Tab");
        reached.push(
          await page.evaluate(() => {
            const focused = document.activeElement;
            return `${focused?.closest("nav") ? "sidebar" : "main"}: ${focused?.textContent.trim()}`;
          }),
        );
      }
      assert.ok(
        reached.some((stop) => stop.includes("New project")),
        `the keys reached no control of the welcome: ${reached.join(" | ")}`,
      );
      const hidden = reached.filter((stop) => stop.startsWith("sidebar"));
      assert.deepEqual(hidden, [], "a key stopped in the folded sidebar");
    },
  },
};

const only = process.argv[2] === undefined ? null : new RegExp(process.argv[2], "u");
const directory = mkdtempSync(join(tmpdir(), "lervo-launch-"));
let failed = 0;
try {
  await buildPage("launch", directory);
  const site = await serve(directory);
  const browser = await (await webkit()).launch();
  const play = async (name, scene, theme) => {
    // Each page keeps its own storage, as each launch of the app has its last one's.
    const context = await browser.newContext({
      viewport: { width: 1280, height: 800 },
      colorScheme: theme,
    });
    const page = await context.newPage();
    const errors = [];
    page.on("pageerror", (error) => errors.push(String(error)));
    try {
      await page.addInitScript(
        ({ kept, answers, versions }) => {
          for (const [key, value] of Object.entries(kept))
            localStorage.setItem(key, JSON.stringify(value));
          globalThis.__scene = { answers, versions };
        },
        { kept: scene.kept, answers: scene.answers, versions: scene.versions },
      );
      await openServed(page, site);
      const last = Math.max(...Object.values(scene.answers).map(({ atMs }) => atMs));
      const seen = await read(page, scene.readMs ?? last + REST_MS);
      assert.deepEqual(errors, []);
      scene.holds(seen);
      await scene.after?.(page);
      process.stdout.write(`ok      ${name} (${theme})\n`);
    } catch (error) {
      failed += 1;
      process.stdout.write(`FAILED  ${name} (${theme})\n        ${error.message}\n`);
    } finally {
      await context.close();
    }
  };
  try {
    // One at a time, so no page's frames wait for another's.
    for (const [name, scene] of Object.entries(SCENES))
      if (only === null || only.test(name))
        for (const theme of ["light", "dark"]) await play(name, scene, theme);
  } finally {
    await browser.close();
    site.close();
  }
} finally {
  rmSync(directory, { recursive: true, force: true });
}
process.exitCode = failed === 0 ? 0 : 1;
