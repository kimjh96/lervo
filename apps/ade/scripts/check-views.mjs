// The view check (ADE motion, "Changing views"). It builds the page of `harness/views`, opens it in
// a headless WebKit, changes views, and reads each glass surface and both views' words at set
// times of the change. WebKit draws no backdrop blur on glass inside a fading layer, so no glass
// surface may sit under a layer whose opacity is below 1; glass both views show in one place
// stands as one surface; glass only the new view shows waits unseen until its view arrives; the
// old view fades out over `change` instead of vanishing, and only then does the new view arrive;
// and a view replaced before it showed never shows (ADE motion, rules 1 and 3). On 2026-12-04 the whole view faded, the reply card with
// it (Mira H17). Headless WebKit draws no blur itself, so the check reads computed values.
//
// It seeks the page's animations to each time instead of waiting for frames, so a slow runner reads
// the same values as a fast one; it reads the copy as it first stands before seeking, so a leaving
// that already ended cannot pass.
//
//   PLAYWRIGHT_SKIP_BROWSER_GC=1 pnpm exec playwright-core install webkit
//   node scripts/check-views.mjs
/* global document, getComputedStyle -- handed to the page */
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { buildPage, openServed, serve, webkit } from "./harness-page.mjs";
import { settle, watchTimers } from "./page-settle.mjs";
import { REPOSITORY_ROOT } from "./interface-sources.mjs";
import { readTokensSync } from "./token-file.mjs";

/** The blur radius of opened floating glass, read from the token so the check follows its value. */
const OPEN_BLUR = Number.parseFloat(
  readTokensSync(REPOSITORY_ROOT, "views").glass.overlay.blur.$value,
);
const isOpenBlur = (blur) => Math.abs(blur - OPEN_BLUR) < 0.5;

/** The times of a crossing to read, in milliseconds from the change. */
const TIMES = [0, 25, 50, 75, 100, 125, 150, 175, 200, 250, 300, 350];

/**
 * Changes the view and reads the crossing: as it first stands, then at each time. For every glass
 * surface it reads the opacity of the layers it sits in, its blur radius, its tint's alpha, its
 * transform, and whether both views share it; and how visible the old view's words still are.
 */
const cross = (page, view) =>
  page.evaluate(
    ([name, times]) => {
      const chain = (element) => {
        let opacity = 1;
        for (let box = element; box !== null; box = box.parentElement)
          opacity *= Number(getComputedStyle(box).opacity);
        return opacity;
      };
      const read = (at) => {
        const glass = [...document.querySelectorAll("[data-glass]")].map((element) => {
          const style = getComputedStyle(element);
          const tint = /rgba?\(([^)]*)\)/u.exec(style.backgroundColor)?.[1].split(",") ?? [];
          return {
            layer: element.closest("[data-leaving]") === null ? "arriving" : "leaving",
            opacity: chain(element),
            blur: Number(/blur\(([\d.]+)px\)/u.exec(style.backdropFilter)?.[1] ?? 0),
            alpha: tint.length === 4 ? Number(tint[3]) : tint.length === 3 ? 1 : 0,
            transform: style.transform,
            shared: element.hasAttribute("data-shared"),
          };
        });
        const leaving = [...document.querySelectorAll("[data-leaving] p")];
        const words = leaving.map(chain);
        const texts = {};
        for (const p of leaving) {
          const text = p.textContent.trim();
          texts[text] = Math.max(texts[text] ?? 0, chain(p));
        }
        const arriving = [...document.querySelectorAll("[data-views] > :not([data-leaving]) p")];
        return {
          at,
          glass,
          words: words.length === 0 ? null : Math.max(...words),
          texts,
          arriving: Math.max(0, ...arriving.map(chain)),
        };
      };
      globalThis.__views.show(name);
      const first = read("first");
      const animations = document.getAnimations();
      return {
        first,
        samples: times.map((time) => {
          for (const animation of animations) animation.currentTime = time;
          return read(time);
        }),
      };
    },
    [view, TIMES],
  );

/** Shows `from`, lets it settle, then changes to `to`. */
async function change(page, from, to) {
  await page.evaluate((view) => globalThis.__views.show(view), from);
  await settle(page);
  return cross(page, to);
}

/** Every glass surface at every time sits in layers that do not fade, and the scene has glass. */
function assertNoFadingGlass({ samples }, scene) {
  assert.ok(
    samples.some((sample) => sample.glass.length > 0),
    `${scene}: the scene has no glass, so nothing was checked`,
  );
  for (const sample of samples)
    for (const glass of sample.glass)
      assert.equal(
        glass.opacity,
        1,
        `${scene} at ${sample.at} ms: ${glass.layer} glass sits in a layer at opacity ${glass.opacity.toFixed(2)}`,
      );
}

const checks = {
  "the old view fades out over change, and the new one arrives only then": async (page) => {
    const { first, samples } = await change(page, "first", "start");
    assert.ok(first.words !== null && first.words > 0.9, `the old words start at ${first.words}`);
    const at = (time) => samples.find((sample) => sample.at === time);
    const middle = at(50)?.words;
    assert.ok(
      middle > 0.1 && middle < 0.9,
      `halfway through change the old words are at ${middle}`,
    );
    const gone = at(125)?.words;
    assert.ok(gone === null || gone < 0.05, `after change the old words are still at ${gone}`);
    // Two views never show at once (ADE motion, rule 3): the new words wait for the old to leave.
    for (const sample of samples.filter((each) => each.at <= 100))
      assert.ok(
        sample.arriving < 0.05,
        `at ${sample.at} ms the new view shows ${sample.arriving} while the old one leaves`,
      );
    assert.ok(samples.at(-1).arriving > 0.95, `the new view ends at ${samples.at(-1).arriving}`);
  },

  "a view replaced before it showed never shows, and a cut-off one leaves from where it was":
    async (page) => {
      const ask = "What should Lervo do?";
      await page.evaluate(() => globalThis.__views.show("first"));
      await settle(page);
      // The start screen waits for the old view to leave, and is replaced before it shows.
      await page.evaluate(() => globalThis.__views.show("start"));
      const unseen = await cross(page, "second");
      for (const sample of [unseen.first, ...unseen.samples])
        assert.ok(
          (sample.texts[ask] ?? 0) < 0.05,
          `at ${sample.at} the start screen, which never showed, shows ${sample.texts[ask]}`,
        );
      // Once it half shows, it leaves from where it was instead of flashing whole.
      await page.evaluate(() => globalThis.__views.show("start"));
      const reached = await page.evaluate((words) => {
        // Paused where it is sought: running, the arrival went on in the runner's own time until
        // the cut, and a slow runner cut a whole view (CI run 47647369429, pli_6d1cb68b).
        for (const animation of document.getAnimations()) {
          animation.pause();
          animation.currentTime = 200;
        }
        const shown = [...document.querySelectorAll("[data-views] > :not([data-leaving]) p")];
        const chain = (element) => {
          let opacity = 1;
          for (let box = element; box !== null; box = box.parentElement)
            opacity *= Number(getComputedStyle(box).opacity);
          return opacity;
        };
        return Math.max(0, ...shown.filter((p) => p.textContent.includes(words)).map(chain));
      }, ask);
      assert.ok(reached > 0.1 && reached < 0.9, `the start screen reached ${reached}`);
      const cut = await cross(page, "first");
      assert.ok(
        (cut.first.texts[ask] ?? 0) <= reached + 0.05,
        `cut off at ${reached.toFixed(2)}, the start screen leaves from ${cut.first.texts[ask]}`,
      );
    },

  "a view that follows one replaced before it showed ends its arrival, and leaves as a copy":
    async (page) => {
      await page.evaluate(() => globalThis.__views.show("first"));
      await settle(page);
      // The start screen is replaced while it still waits, so the second view inherits its wait.
      await page.evaluate(() => {
        globalThis.__views.show("start");
        globalThis.__views.show("second");
      });
      await settle(page);
      const marked = await page.evaluate(
        () =>
          document.querySelectorAll("[data-views] > [data-enter], [data-views] > [data-after]")
            .length,
      );
      assert.equal(marked, 0, `the second view still carries ${marked} arrival marks`);
      // Shown whole, it leaves as a copy from whole, not unseen in one frame (Orin, pli_c222a814).
      const leaving = await cross(page, "first");
      const words = leaving.first.texts["Ship the release. ".repeat(40).trim()] ?? 0;
      assert.ok(words > 0.9, `the second view, shown whole, leaves from ${words}`);
    },

  "glass never sits in a fading layer as a view arrives or leaves": async (page) => {
    for (const [from, to] of [
      ["start", "first"],
      ["first", "start"],
      ["first", "narrow"],
    ])
      assertNoFadingGlass(await change(page, from, to), `${from} to ${to}`);
  },

  "glass only the new view shows waits unseen, then opens with its view": async (page) => {
    const { samples } = await change(page, "start", "first");
    for (const sample of samples.filter((each) => each.at < 120))
      for (const glass of sample.glass.filter((each) => each.layer === "arriving"))
        assert.ok(
          glass.blur < 0.5 && glass.alpha < 0.01,
          `at ${sample.at} ms the new view's glass already shows blur ${glass.blur} and tint ${glass.alpha}`,
        );
    const opened = samples.at(-1).glass.filter((each) => each.layer === "arriving");
    assert.ok(opened.length > 0, "the new view shows no glass");
    for (const glass of opened)
      assert.ok(
        isOpenBlur(glass.blur) && glass.alpha > 0.3,
        `the opened glass shows blur ${glass.blur}`,
      );
  },

  "the reply card both conversations show stays whole while its content changes": async (page) => {
    const crossing = await change(page, "first", "second");
    assertNoFadingGlass(crossing, "first to second");
    for (const sample of [crossing.first, ...crossing.samples]) {
      const card = sample.glass.find((glass) => glass.layer === "arriving");
      assert.ok(card !== undefined, `at ${sample.at}: the second conversation shows no reply card`);
      assert.ok(card.shared, `at ${sample.at}: the second conversation's card is not shared`);
      assert.ok(
        isOpenBlur(card.blur) && card.transform === "none",
        `at ${sample.at}: the card shows blur ${card.blur} and ${card.transform}`,
      );
      for (const copy of sample.glass.filter((glass) => glass.layer === "leaving" && glass.shared))
        assert.equal(copy.blur, 0, `at ${sample.at}: the old card draws a second glass`);
    }
  },
};

const directory = mkdtempSync(join(tmpdir(), "lervo-views-"));
let failed = 0;
try {
  await buildPage("views", directory);
  const site = await serve(directory);
  const browser = await (await webkit()).launch();
  try {
    for (const [name, check] of Object.entries(checks)) {
      const page = await browser.newPage({ viewport: { width: 960, height: 600 } });
      const errors = [];
      page.on("pageerror", (error) => errors.push(String(error)));
      try {
        await watchTimers(page);
        await openServed(page, site);
        await page.waitForFunction(() => globalThis.__views !== undefined);
        await check(page);
        assert.deepEqual(errors, []);
        process.stdout.write(`ok      ${name}\n`);
      } catch (error) {
        failed += 1;
        process.stdout.write(`FAILED  ${name}\n        ${error.message}\n`);
      } finally {
        await page.close();
      }
    }
  } finally {
    await browser.close();
    site.close();
  }
} finally {
  rmSync(directory, { recursive: true, force: true });
}
process.exitCode = failed === 0 ? 0 : 1;
