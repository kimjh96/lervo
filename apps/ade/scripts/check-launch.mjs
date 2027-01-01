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
/* global document -- handed to the page */
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { buildPage, openServed, serve, webkit } from "./harness-page.mjs";
import {
  cameAt,
  foldedOver,
  footerKept,
  movedAlong,
  read,
  rowOf,
  SAME_PX,
  slid,
  stood,
  together,
} from "./launch-rows.mjs";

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
/** How much later than the one before it each stylesheet asked for after the page's own arrives. */
const LATE_STYLE_MS = 100;
/** Past the last of them, so the scene also reads the notice with its style. */
const STYLES_READ_MS = 5_000;
/** Tab presses that pass every control of the first run, twice over. */
const TABS = 12;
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
  "a notice stands in its own style from its first frame while other stylesheets still come": {
    kept: {},
    versions: UPDATED,
    lateStyles: true,
    readMs: STYLES_READ_MS,
    answers: {
      "workspace.list": { atMs: LATE_MS, result: { workspaces: [], commands: COMMANDS } },
      "repository.list": { atMs: LATE_MS, result: { repositories: [] } },
    },
    holds: (seen) => footerKept(seen, ...FOOTER),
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
      foldedOver(seen, FOLDED_PX);
      assert.ok(
        !Object.keys(seen).some((name) => name.includes("New work")),
        "the empty sidebar showed its rows",
      );
      footerKept(seen, ...FOOTER);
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

/**
 * Holds each stylesheet the page asks for once it has loaded, one after another. WebKit applies
 * none of those that came while one is still on its way, and paints without them. One asked for
 * earlier would hold the page's load, which the reading waits for.
 */
const holdLateStyles = async (page) => {
  let loaded = false;
  let held = 0;
  page.once("load", () => (loaded = true));
  await page.route("**/*.css", async (route) => {
    if (loaded) await new Promise((done) => setTimeout(done, (held += 1) * LATE_STYLE_MS));
    await route.continue();
  });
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
      if (scene.lateStyles) await holdLateStyles(page);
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
