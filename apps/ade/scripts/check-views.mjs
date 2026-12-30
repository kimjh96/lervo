// The view check (ADE motion, "Changing views"). It builds the page of `test/harness/views`, opens it in
// a headless WebKit, changes views, and reads each glass surface and both views' words at set
// times of the change. WebKit draws no backdrop blur on glass inside a fading layer, so no glass
// surface may sit under a layer whose opacity is below 1; glass both views show in one place
// stands as one surface; glass only the new view shows opens from nothing with its view; the old
// view fades out as the new one fades in, on one clock, so their opacities add up to 1; and a view
// replaced before it showed never shows (ADE motion, rules 1 and 3). On 2026-12-04 the whole view
// faded, the reply card with it (Mira H17); until 2026-12-08 the new view waited for the old one to
// leave, and the place showed 0.82 of a view at 32 ms, and views changed 48 ms apart left it at 0.84.
// Headless WebKit draws no blur itself, so the check reads computed values. WebKit holds what fades
// as a picture of its own size, so a view without glass fades by what it holds, never as a box as
// large as the main area (pli_6a41303f).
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
const cross = (page, view, times = TIMES) =>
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
          // A floating surface's glass is the layer under what it holds, not its own box; only the
          // blur behind a modal is a box of its own.
          const under = element.getAttribute("data-glass") === "backdrop" ? null : "::before";
          const style = getComputedStyle(element, under);
          const tint = /rgba?\(([^)]*)\)/u.exec(style.backgroundColor)?.[1].split(",") ?? [];
          return {
            layer: element.closest("[data-leaving]") === null ? "arriving" : "leaving",
            opacity: chain(element),
            blur: Number(/blur\(([\d.]+)px\)/u.exec(style.backdropFilter)?.[1] ?? 0),
            alpha: tint.length === 4 ? Number(tint[3]) : tint.length === 3 ? 1 : 0,
            transform: getComputedStyle(element).transform,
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
    [view, times],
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
  "the old view fades out as the new one fades in, on one clock": async (page) => {
    const { first, samples } = await change(page, "first", "start");
    assert.ok(first.words !== null && first.words > 0.9, `the old words start at ${first.words}`);
    assert.ok(first.arriving < 0.1, `the new view starts at ${first.arriving}`);
    // The place is never empty and never doubled (ADE motion, rule 3): the two add up to 1.
    for (const sample of samples) {
      const sum = (sample.words ?? 0) + sample.arriving;
      assert.ok(
        sum > 0.9 && sum < 1.1,
        `at ${sample.at} ms the place shows ${sum.toFixed(2)} of a view: old ${sample.words}, new ${sample.arriving}`,
      );
    }
    const at = (time) => samples.find((sample) => sample.at === time);
    const middle = at(100);
    assert.ok(
      middle.words > 0.1 && middle.words < 0.9 && middle.arriving > 0.1 && middle.arriving < 0.9,
      `halfway the old words are at ${middle.words} and the new at ${middle.arriving}`,
    );
    for (const sample of samples.filter((each) => each.at >= 200)) {
      assert.ok(
        sample.words === null || sample.words < 0.05,
        `at ${sample.at} ms the old words are still at ${sample.words}`,
      );
      assert.ok(sample.arriving > 0.95, `at ${sample.at} ms the new view is at ${sample.arriving}`);
    }
  },

  "views changed 48 ms apart cross on one clock": async (page) => {
    await page.evaluate(() => globalThis.__views.show("first"));
    await settle(page);
    const samples = await page.evaluate(
      ([times, apart]) => {
        const chain = (element) => {
          let opacity = 1;
          for (let box = element; box !== null; box = box.parentElement)
            opacity *= Number(getComputedStyle(box).opacity);
          return opacity;
        };
        // Each motion that still runs stands where its own clock is; one that ended stays ended.
        const running = () =>
          document.getAnimations().filter((animation) => animation.playState !== "finished");
        globalThis.__views.show("start");
        for (const animation of running()) {
          animation.pause();
          animation.currentTime = apart;
        }
        globalThis.__views.show("second");
        const clocks = running().map((animation) => {
          animation.pause();
          return [animation, animation.currentTime ?? 0];
        });
        return times.map((time) => {
          for (const [animation, start] of clocks) animation.currentTime = start + time;
          const copies = [...document.querySelectorAll("[data-views] > [data-leaving]")].map(
            (copy) => Math.max(0, ...[...copy.querySelectorAll("p")].map(chain)),
          );
          const arriving = [...document.querySelectorAll("[data-views] > :not([data-leaving]) p")];
          return { at: time, copies, arriving: Math.max(0, ...arriving.map(chain)) };
        });
      },
      [TIMES, 48],
    );
    assert.equal(samples[0].copies.length, 2, `the place holds ${samples[0].copies.length} copies`);
    // Every copy leaves on the newest view's clock, so what leaves and what arrives add up to 1
    // in every frame; a copy left on its own clock ended first, and the place showed 0.84 of a
    // view (pli_ea6b0b25).
    for (const { at, copies, arriving } of samples) {
      const sum = copies.reduce((total, copy) => total + copy, arriving);
      assert.ok(
        sum > 0.9 && sum < 1.1,
        `at ${at} ms the place shows ${sum.toFixed(2)} of a view: copies ${copies.map((copy) => copy.toFixed(2)).join(" and ")}, new ${arriving.toFixed(2)}`,
      );
    }
  },

  "a view replaced before it showed never shows, and a cut-off one leaves from where it was":
    async (page) => {
      const ask = "What should Lervo do?";
      await page.evaluate(() => globalThis.__views.show("first"));
      await settle(page);
      // The start screen is held where it starts, unseen, and replaced there: it leaves from the
      // nothing it showed.
      await page.evaluate(() => {
        globalThis.__views.show("start");
        for (const animation of document.getAnimations()) {
          animation.pause();
          animation.currentTime = 0;
        }
      });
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
          animation.currentTime = 100;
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
      // The start screen is replaced in the moment it is shown, so it never renders.
      await page.evaluate(() => {
        globalThis.__views.show("start");
        globalThis.__views.show("second");
      });
      await settle(page);
      const marked = await page.evaluate(
        () => document.querySelectorAll("[data-views] > [data-enter]").length,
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

  "a view without glass fades as pictures of what it holds, not of the main area": async (page) => {
    for (const [from, to, layer] of [
      ["first", "start", ":not([data-leaving])"],
      ["start", "first", "[data-leaving]"],
    ]) {
      await page.evaluate((view) => globalThis.__views.show(view), from);
      await settle(page);
      const { faded, words } = await page.evaluate(
        ([view, layer]) => {
          globalThis.__views.show(view);
          const sizeOf = (element) => [element.offsetWidth, element.offsetHeight];
          const root = document.querySelector(`[data-views] > ${layer}`);
          return {
            faded: root.getAnimations({ subtree: true }).map(({ effect }) => sizeOf(effect.target)),
            words: sizeOf(root.querySelector("p")),
          };
        },
        [to, layer],
      );
      // One fade, of the words alone: nothing around them fades, and nothing fades twice.
      assert.deepEqual(faded, [words], `${from} to ${to}: the start screen fades as ${faded}`);
    }
  },

  "glass only the new view shows opens from nothing with its view": async (page) => {
    const { first, samples } = await change(page, "start", "first");
    for (const glass of first.glass.filter((each) => each.layer === "arriving"))
      assert.ok(
        glass.blur < 0.5 && glass.alpha < 0.01,
        `the new view's glass starts with blur ${glass.blur} and tint ${glass.alpha}`,
      );
    // Glass and what it holds open together (ADE motion, "One smoothness"): the blur's share of
    // its open radius stays within 0.1 of the view's opacity.
    for (const sample of samples)
      for (const glass of sample.glass.filter((each) => each.layer === "arriving"))
        assert.ok(
          Math.abs(glass.blur / OPEN_BLUR - sample.arriving) <= 0.1,
          `at ${sample.at} ms the glass is ${(glass.blur / OPEN_BLUR).toFixed(2)} open while its view shows ${sample.arriving.toFixed(2)}`,
        );
    const opened = samples.at(-1).glass.filter((each) => each.layer === "arriving");
    assert.ok(opened.length > 0, "the new view shows no glass");
    for (const glass of opened)
      assert.ok(
        isOpenBlur(glass.blur) && glass.alpha > 0.3,
        `the opened glass shows blur ${glass.blur}`,
      );
  },

  "glass cut off as it opens leaves from what it showed": async (page) => {
    await page.evaluate(() => globalThis.__views.show("start"));
    await settle(page);
    // Held partway through its opening, so a slow runner does not open it whole before the cut.
    const partway = 75;
    const { samples } = await cross(page, "first", [partway]);
    const shown = samples[0].glass;
    await page.evaluate((at) => {
      for (const animation of document.getAnimations()) {
        animation.pause();
        animation.currentTime = at;
      }
    }, partway);
    const { first } = await cross(page, "start");
    const left = first.glass.filter((each) => each.layer === "leaving");
    assert.ok(left.length > 0 && left.length === shown.length, `${left.length} glass left`);
    left.forEach((glass, index) => {
      const was = shown[index];
      assert.ok(was.blur > 1 && was.blur < OPEN_BLUR - 1, `it was not opening: ${was.blur}`);
      assert.ok(
        Math.abs(glass.blur - was.blur) < 0.5 && Math.abs(glass.alpha - was.alpha) < 0.02,
        `it showed blur ${was.blur} and tint ${was.alpha}, and leaves from ${glass.blur} and ${glass.alpha}`,
      );
    });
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
