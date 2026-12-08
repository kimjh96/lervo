// The accessibility pass (ADE design system, "Accessibility"; ADE review checklist, A13). It builds
// the component catalog, opens it in a headless WebKit on the opaque material, and runs four checks
// in light and dark: axe-core's WCAG 2.2 A and AA rules, the contrast of every text as rendered, a
// keyboard walk through every control, and the catalog in the smallest window at 200% zoom. Under
// the reduced motion it opens with, it also closes the sheet by Cancel and by Escape. It
// compares builds, so a pull request runs it on its branch and on `main`; it never replaces the
// real-window check (ADE craft rules, 17).
//
//   PLAYWRIGHT_SKIP_BROWSER_GC=1 pnpm exec playwright-core install webkit
//   node scripts/check-accessibility.mjs
/* global document, getComputedStyle, innerWidth, NodeFilter, requestAnimationFrame -- handed to the page */
import { readFileSync, mkdtempSync, rmSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { contrastFailures, contrastSelfCheck, measured } from "./accessibility-contrast.mjs";
import { buildCatalog, openServed, serve, webkit } from "./harness-page.mjs";

const AXE = readFileSync(createRequire(import.meta.url).resolve("axe-core/axe.min.js"), "utf8");
const WCAG = ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22a", "wcag22aa"];
/** The smallest window (`tauri.conf.json`), in CSS pixels at 200% zoom. */
const ZOOMED = { width: 960 / 2, height: 600 / 2 };
/** How many Tab presses the keyboard walk takes at most before it calls the order a trap. */
const MAX_STEPS = 600;
/** How many frames a sheet may take to leave under reduced motion, where its closing lasts none. */
const SHEET_FRAMES = 3;

/** axe-core's violations of WCAG 2.2 A and AA, one line per rule with its first element. */
async function axeViolations(page) {
  await page.addScriptTag({ content: AXE });
  const violations = await page.evaluate(
    async (tags) =>
      (await globalThis.axe.run(document, { runOnly: { type: "tag", values: tags } })).violations,
    WCAG,
  );
  return violations.flatMap((rule) =>
    rule.nodes.map((node) => {
      const data = node.any[0]?.data;
      const measured =
        data?.contrastRatio === undefined
          ? ""
          : ` (${data.contrastRatio}:1, ${data.fgColor} on ${data.bgColor})`;
      return `axe ${rule.id}: ${node.target.join(" ")}${measured}`;
    }),
  );
}

/** How many keyboard stops the walk reached, so a check that saw nothing never passes silently. */
const covered = { stops: 0 };

/**
 * The focused element, marked so the walk knows when it comes back to a stop, and whether focus
 * draws something it lacks without it: an outline, a shadow, or an edge on it or its two parents.
 */
const focusState = (page) =>
  page.evaluate(() => {
    const element = document.activeElement;
    if (element === null || element === document.body) return null;
    const look = () =>
      [element, element.parentElement, element.parentElement?.parentElement]
        .filter(Boolean)
        .map((box) => {
          const style = getComputedStyle(box);
          return `${style.outlineStyle} ${style.outlineWidth} ${style.boxShadow} ${style.borderColor}`;
        })
        .join("|");
    const focused = look();
    element.blur();
    const rest = look();
    element.focus({ preventScroll: true });
    const visited = element.dataset.accessibilityStop !== undefined;
    element.dataset.accessibilityStop = "";
    return {
      name: `${element.tagName.toLowerCase()} "${(element.getAttribute("aria-label") ?? element.textContent ?? "").trim().slice(0, 30)}"`,
      section: element.closest("section")?.id ?? "index",
      visited,
      ringed: focused !== rest,
    };
  });

/** The controls a key should reach that the walk never did. */
const unreached = (page) =>
  page.evaluate(() =>
    [
      ...document.querySelectorAll(
        "button, a[href], input:not([type='hidden']), select, textarea, [tabindex]",
      ),
    ]
      .filter(
        (element) =>
          element.dataset.accessibilityStop === undefined &&
          element.tabIndex >= 0 &&
          !element.matches(":disabled") &&
          element.closest("[inert], [aria-hidden='true']") === null &&
          element.getClientRects().length > 0 &&
          getComputedStyle(element).visibility === "visible",
      )
      .map(
        (element) =>
          `${element.closest("section")?.id ?? "index"}: ${element.tagName.toLowerCase()} "${(element.getAttribute("aria-label") ?? element.textContent ?? "").trim().slice(0, 30)}"`,
      ),
  );

/** Option-Tab through the catalog until focus leaves it or comes back to where it started. */
async function walk(page, failures) {
  let first = null;
  await page.evaluate(() => document.body.focus());
  for (let step = 0; step < MAX_STEPS; step += 1) {
    // WebKit on macOS moves Tab between fields only, as the system does until the person turns
    // on keyboard navigation; Option-Tab reaches every control.
    await page.keyboard.press("Alt+Tab");
    const state = await focusState(page);
    if (state === null) return;
    if (state.visited) {
      if (state.name !== first)
        failures.push(
          `keyboard ${state.section}: focus comes back to ${state.name} before the end`,
        );
      return;
    }
    first ??= state.name;
    covered.stops += 1;
    if (!state.ringed)
      failures.push(`keyboard ${state.section}: ${state.name} draws no focus ring`);
  }
  failures.push(`keyboard: focus never left the catalog after ${MAX_STEPS} presses`);
}

/** The keyboard walk: every stop draws a ring, nothing holds focus, and every control is reached. */
async function keyboardFailures(page) {
  const failures = [];
  await walk(page, failures);
  for (const control of await unreached(page))
    failures.push(`keyboard ${control} is never reached`);
  return failures;
}

/**
 * Under reduced motion a sheet's closing lasts no time, so Cancel and Escape take it away within a
 * few frames, through the same ending its full closing has (ADE motion, principle 9).
 */
async function sheetFailures(page) {
  const failures = [];
  const demo = page.locator("section#Sheet");
  for (const how of ["Cancel", "Escape"]) {
    await demo.getByRole("button", { name: "Hire an Agent", exact: true }).click();
    const dialog = page.getByRole("dialog");
    await dialog.waitFor();
    if (how === "Cancel") await dialog.getByRole("button", { name: "Cancel" }).click();
    else await page.keyboard.press("Escape");
    const gone = await page.evaluate(async (most) => {
      for (let frame = 0; frame <= most; frame += 1) {
        if (document.querySelector("[role='dialog']") === null) return true;
        await new Promise(requestAnimationFrame);
      }
      return false;
    }, SHEET_FRAMES);
    if (!gone) {
      failures.push(`sheet: ${how} leaves it open ${SHEET_FRAMES} frames under reduced motion`);
      return failures;
    }
  }
  return failures;
}

/**
 * At 200% of the smallest window, every demo has the window's whole width, without the catalog's
 * index, and neither runs past it nor cuts a word: a text that a box clips without an ellipsis.
 */
async function zoomFailures(page) {
  return page.evaluate(() => {
    const layout = document.querySelector("#root > *");
    layout.style.gridTemplateColumns = "minmax(0, 1fr)";
    for (const index of layout.querySelectorAll(":scope > nav")) index.style.display = "none";
    const failures = [];
    for (const section of document.querySelectorAll("section")) {
      const right = innerWidth;
      const walker = document.createTreeWalker(section, NodeFilter.SHOW_TEXT);
      for (let text = walker.nextNode(); text !== null; text = walker.nextNode()) {
        const element = text.parentElement;
        if (text.textContent.trim() === "" || element.closest("svg, [aria-hidden='true']"))
          continue;
        if (getComputedStyle(element).visibility !== "visible") continue;
        const range = document.createRange();
        range.selectNodeContents(text);
        const box = range.getBoundingClientRect();
        if (box.width === 0) continue;
        const words = `"${text.textContent.trim().slice(0, 30)}"`;
        if (box.right > right + 1) {
          failures.push(`zoom ${section.id}: ${words} runs past the window`);
          continue;
        }
        for (let clip = element; clip !== section; clip = clip.parentElement) {
          const style = getComputedStyle(clip);
          if (!/hidden|clip/u.test(style.overflowX)) continue;
          const edge = clip.getBoundingClientRect().right;
          if (box.right > edge + 1 && style.textOverflow !== "ellipsis")
            failures.push(`zoom ${section.id}: ${words} is cut without an ellipsis`);
          break;
        }
      }
    }
    if (document.documentElement.scrollWidth > innerWidth + 1) {
      const wide = [...document.querySelectorAll("section *")]
        .filter((element) => element.getBoundingClientRect().right > innerWidth + 1)
        .at(-1);
      failures.push(
        `zoom ${wide?.closest("section")?.id}: the catalog scrolls sideways to ${document.documentElement.scrollWidth} px, past the edge ${wide?.tagName.toLowerCase()}.${String(wide?.className).split(" ")[0]}`,
      );
    }
    return [...new Set(failures)];
  });
}

async function openCatalog(browser, site, mode, viewport) {
  const page = await browser.newPage({ viewport, deviceScaleFactor: 1 });
  // A busy machine draws slowly; a slow page is not a failure of the interface.
  page.setDefaultTimeout(120_000);
  await page.emulateMedia({ colorScheme: mode, reducedMotion: "reduce" });
  await openServed(page, site);
  await page.waitForSelector("section");
  await page.evaluate((theme) => {
    document.documentElement.dataset.theme = theme;
  }, mode);
  // A theme change runs the control color transitions; the checks read the colors they end on.
  await page.waitForTimeout(300);
  await page.evaluate(() => {
    for (const animation of document.getAnimations())
      if (animation.effect?.getComputedTiming().iterations !== Infinity) animation.finish();
  });
  return page;
}

const directory = mkdtempSync(join(tmpdir(), "lervo-accessibility-"));
const failures = [];
try {
  await buildCatalog(directory);
  const site = await serve(directory);
  const browser = await (await webkit()).launch();
  try {
    for (const mode of ["light", "dark"]) {
      const page = await openCatalog(browser, site, mode, { width: 1200, height: 900 });
      for (const line of await axeViolations(page)) failures.push(`${mode} ${line}`);
      if (mode === "light") await contrastSelfCheck(page);
      for (const line of await contrastFailures(page)) failures.push(`${mode} ${line}`);
      if (mode === "light") failures.push(...(await keyboardFailures(page)));
      if (mode === "light") failures.push(...(await sheetFailures(page)));
      await page.close();
      const zoomed = await openCatalog(browser, site, mode, ZOOMED);
      for (const line of await zoomFailures(zoomed)) failures.push(`${mode} ${line}`);
      await zoomed.close();
    }
  } finally {
    await browser.close();
    site.close();
  }
} finally {
  rmSync(directory, { recursive: true, force: true });
}
if (measured.texts === 0) failures.push("contrast: no text was measured");
if (covered.stops === 0) failures.push("keyboard: Tab reached no control");
for (const line of failures) process.stdout.write(`FAILED  ${line}\n`);
const skippedTexts = Object.entries(measured.skipped)
  .map(([reason, count]) => `${count} ${reason}`)
  .join(", ");
process.stdout.write(
  `measured ${measured.texts} texts in both modes and ${covered.stops} keyboard stops; ` +
    `skipped ${skippedTexts}\n`,
);
process.stdout.write(`accessibility pass: ${failures.length} finding(s)\n`);
process.exitCode = failures.length === 0 ? 0 : 1;
