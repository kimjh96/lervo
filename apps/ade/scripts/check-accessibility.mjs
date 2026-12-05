// The accessibility pass (ADE design system, "Accessibility"; ADE review checklist, A13). It builds
// the component catalog, opens it in a headless WebKit on the opaque material, and runs four checks
// in light and dark: axe-core's WCAG 2.2 A and AA rules, the contrast of every text as rendered, a
// keyboard walk through every control, and the catalog in the smallest window at 200% zoom. It
// compares builds, so a pull request runs it on its branch and on `main`; it never replaces the
// real-window check (ADE craft rules, 17).
//
//   PLAYWRIGHT_SKIP_BROWSER_GC=1 pnpm exec playwright-core install webkit
//   node scripts/check-accessibility.mjs
/* global document, getComputedStyle, Image, innerWidth, NodeFilter -- handed to the page */
import { readFileSync, mkdtempSync, rmSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { buildCatalog, serve, webkit } from "./harness-page.mjs";

const AXE = readFileSync(createRequire(import.meta.url).resolve("axe-core/axe.min.js"), "utf8");
const WCAG = ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22a", "wcag22aa"];
/** The smallest window (`tauri.conf.json`), in CSS pixels at 200% zoom. */
const ZOOMED = { width: 960 / 2, height: 600 / 2 };
/** How many Tab presses the keyboard walk takes at most before it calls the order a trap. */
const MAX_STEPS = 600;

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

/**
 * Every text of a section and its box, and how many it skips and why: a disabled control, which
 * WCAG exempts; a text below full opacity, which only a fade or a dimmed control draws; a text in
 * the fade at a scrolling list's edge (`--scroll-edge-top` and `--scroll-edge-bottom`), which dims
 * rows on purpose; a text under another mask, such as a folded message's last line; and a hidden
 * one. A row of a scrolling list outside its fades is measured.
 */
const textsOf = (section) =>
  section.evaluate((root) => {
    const origin = root.getBoundingClientRect();
    const texts = [];
    const skipped = { disabled: 0, faint: 0, faded: 0, masked: 0, hidden: 0 };
    /** Whether a box crosses the fade a scrolling list draws at an edge that hides rows. */
    const inFade = (list, box) => {
      const style = getComputedStyle(list);
      const edge = list.getBoundingClientRect();
      const top = Number.parseFloat(style.getPropertyValue("--scroll-edge-top")) || 0;
      const bottom = Number.parseFloat(style.getPropertyValue("--scroll-edge-bottom")) || 0;
      return (
        (list.hasAttribute("data-hidden-above") && box.top < edge.top + top) ||
        (list.hasAttribute("data-hidden-below") && box.bottom > edge.bottom - bottom)
      );
    };
    for (const element of root.querySelectorAll("*")) {
      const own = [...element.childNodes].filter(
        (node) => node.nodeType === 3 && node.textContent.trim() !== "",
      );
      if (own.length === 0 || element.closest("svg")) continue;
      if (element.closest(":disabled, [aria-disabled='true']")) {
        skipped.disabled += 1;
        continue;
      }
      // Each text node's own lines, so nothing drawn between two of them, such as an icon or a
      // code chip's fill, is taken for the words' ink (Orin on #1130).
      const lines = own.flatMap((node) => {
        // The words alone: a node's spaces reach the element drawn beside it.
        const text = node.textContent;
        const range = document.createRange();
        range.setStart(node, text.length - text.trimStart().length);
        range.setEnd(node, text.trimEnd().length);
        return [...range.getClientRects()]
          .filter((rect) => rect.width >= 1 && rect.height >= 1)
          .map((rect) => ({ rect, words: node.textContent.trim() }));
      });
      const style = getComputedStyle(element);
      if (lines.length === 0 || style.visibility !== "visible") {
        skipped.hidden += 1;
        continue;
      }
      const box = {
        top: Math.min(...lines.map((line) => line.rect.top)),
        bottom: Math.max(...lines.map((line) => line.rect.bottom)),
      };
      let opacity = 1;
      let reason = null;
      for (let up = element; up !== null && up !== root.parentElement; up = up.parentElement) {
        const look = getComputedStyle(up);
        opacity *= Number(look.opacity);
        if (look.maskImage === "none" && look.webkitMaskImage === "none") continue;
        const scrolls =
          up.hasAttribute("data-hidden-above") || up.hasAttribute("data-hidden-below");
        const edges = look.getPropertyValue("--scroll-edge-top") !== "";
        if (scrolls || edges) {
          if (inFade(up, box)) reason ??= "faded";
        } else reason ??= "masked";
      }
      if (opacity < 0.99) reason ??= "faint";
      if (reason !== null) {
        skipped[reason] += 1;
        continue;
      }
      const size = Number.parseFloat(style.fontSize);
      const large = size >= 24 || (size >= 18.66 && Number(style.fontWeight) >= 700);
      // Rounded inward, so a box never takes in a column of what is drawn beside the words.
      for (const { rect, words } of lines) {
        const x = Math.ceil(rect.left - origin.left);
        const y = Math.ceil(rect.top - origin.top);
        texts.push({
          words: words.slice(0, 40),
          large,
          x,
          y,
          width: Math.floor(rect.right - origin.left) - x,
          height: Math.floor(rect.bottom - origin.top) - y,
        });
      }
    }
    return { texts, skipped };
  });

/**
 * The contrast of each text as WebKit drew it: the background is the most common color in the
 * text's own box, and the text the drawn color farthest from it, so anti-aliased edges never lower
 * the ratio.
 */
const renderedRatios = (page, png, texts) =>
  page.evaluate(
    async ([source, boxes]) => {
      const image = new Image();
      image.src = `data:image/png;base64,${source}`;
      await image.decode();
      const canvas = document.createElement("canvas");
      canvas.width = image.width;
      canvas.height = image.height;
      const context = canvas.getContext("2d", { willReadFrequently: true });
      context.drawImage(image, 0, 0);
      const channel = (value) => {
        const c = value / 255;
        return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
      };
      const luminance = (r, g, b) =>
        0.2126 * channel(r) + 0.7152 * channel(g) + 0.0722 * channel(b);
      return boxes.map((box) => {
        // The text's own box: a wider one could take in an edge or an icon darker than the words.
        const x = Math.max(0, box.x);
        const y = Math.max(0, box.y);
        const width = Math.min(canvas.width - x, box.width);
        const height = Math.min(canvas.height - y, box.height);
        if (width < 1 || height < 1) return { ...box, ratio: null };
        const { data } = context.getImageData(x, y, width, height);
        const counts = new Map();
        for (let index = 0; index < data.length; index += 4) {
          const key = (data[index] << 16) | (data[index + 1] << 8) | data[index + 2];
          counts.set(key, (counts.get(key) ?? 0) + 1);
        }
        const background = [...counts.entries()].sort((a, b) => b[1] - a[1])[0][0];
        const back = luminance(background >> 16, (background >> 8) & 255, background & 255);
        let ratio = 1;
        for (const key of counts.keys()) {
          const ink = luminance(key >> 16, (key >> 8) & 255, key & 255);
          ratio = Math.max(ratio, (Math.max(ink, back) + 0.05) / (Math.min(ink, back) + 0.05));
        }
        return { ...box, ratio };
      });
    },
    [png.toString("base64"), texts],
  );

/** How much each check covered, so a check that saw nothing never passes in silence. */
const covered = { texts: 0, stops: 0 };
/** How many texts the contrast check skipped in both modes, by why. */
const skippedTexts = { disabled: 0, faint: 0, faded: 0, masked: 0, hidden: 0 };

/**
 * Proves the contrast check sees its own failure: grey words on white, 2.8:1, around a black
 * chip. A box over both words took the chip's black for their ink and passed them (Orin on #1130).
 */
async function contrastSelfCheck(page) {
  await page.evaluate(() => {
    const section = document.createElement("section");
    section.id = "contrast-self-check";
    section.style.cssText = "background:#fff;color:#999;padding:8px;font:14px sans-serif";
    const chip = '<span style="background:#000;color:#000;padding:0 4px">chip</span>';
    section.innerHTML = `<p style="margin:0">Pale words ${chip} beside it</p>`;
    document.body.prepend(section);
  });
  const section = page.locator("#contrast-self-check");
  const { texts } = await textsOf(section);
  const ratios = await renderedRatios(page, await section.screenshot(), texts);
  await page.evaluate(() => document.querySelector("#contrast-self-check")?.remove());
  const pale = ratios.filter((text) => text.words !== "chip");
  if (pale.length === 0 || pale.some((text) => text.ratio === null || text.ratio >= 4.5))
    throw new Error(
      `The contrast check passed pale words beside a dark chip: ${JSON.stringify(pale)}`,
    );
}

/** Every text under 4.5:1, or 3:1 for large text, as rendered in each section. */
async function contrastFailures(page) {
  const failures = [];
  for (const section of await page.locator("section").all()) {
    const { texts, skipped } = await textsOf(section);
    covered.texts += texts.length;
    for (const [reason, count] of Object.entries(skipped)) skippedTexts[reason] += count;
    if (texts.length === 0) continue;
    const name = await section.getAttribute("id");
    const png = await section.screenshot({ animations: "disabled" });
    for (const text of await renderedRatios(page, png, texts)) {
      const minimum = text.large ? 3 : 4.5;
      if (text.ratio !== null && text.ratio < minimum)
        failures.push(
          `contrast ${name}: "${text.words}" ${text.ratio.toFixed(2)}:1 < ${minimum}:1`,
        );
    }
  }
  return failures;
}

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

async function open(browser, site, mode, viewport) {
  const page = await browser.newPage({ viewport, deviceScaleFactor: 1 });
  // A busy machine draws slowly; a slow page is not a failure of the interface.
  page.setDefaultTimeout(120_000);
  await page.emulateMedia({ colorScheme: mode, reducedMotion: "reduce" });
  await page.goto(site.url);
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
      const page = await open(browser, site, mode, { width: 1200, height: 900 });
      for (const line of await axeViolations(page)) failures.push(`${mode} ${line}`);
      if (mode === "light") await contrastSelfCheck(page);
      for (const line of await contrastFailures(page)) failures.push(`${mode} ${line}`);
      if (mode === "light") failures.push(...(await keyboardFailures(page)));
      await page.close();
      const zoomed = await open(browser, site, mode, ZOOMED);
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
if (covered.texts === 0) failures.push("contrast: no text was measured");
if (covered.stops === 0) failures.push("keyboard: Tab reached no control");
for (const line of failures) process.stdout.write(`FAILED  ${line}\n`);
process.stdout.write(
  `measured ${covered.texts} texts in both modes and ${covered.stops} keyboard stops; skipped ${Object.entries(
    skippedTexts,
  )
    .map(([reason, count]) => `${count} ${reason}`)
    .join(", ")}\n`,
);
process.stdout.write(`accessibility pass: ${failures.length} finding(s)\n`);
process.exitCode = failures.length === 0 ? 0 : 1;
