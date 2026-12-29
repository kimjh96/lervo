// The layout check's sidebar footer notice (ADE design system, "States"): the line shows the hover
// of the button that opens its details and keeps it while that button is held, and the pointer on
// its action, a button of its own, leaves the line as it is. Until 2026-12-07 holding Restart down
// darkened the whole line; until pli_f72d03f2 holding the line stepped its fill again, which the
// color transition faded in, so a press read as a flicker (Mira).
// A detail whose chunk could not load keeps its failure line, and "Restart" relaunches the window,
// whose new process loads it (pli_6e6faee6). In #1689 mounting the detail loaded the chunk a
// second time, so the line went away and came back and one press imported twice; and its "Try
// again" imported again in the same page, which headless WebKit failed without a request once the
// module could not be fetched (pli_6e6faee6), so the detail never opened.
/* global document, Element, getComputedStyle, MutationObserver, requestAnimationFrame -- handed to the page */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const MESSAGES = JSON.parse(
  readFileSync(new URL("../src/i18n/messages.en.json", import.meta.url), "utf8"),
);
const words = (id) => MESSAGES[id].defaultMessage;
/** What a part whose chunk could not load says, as the app's catalog words it, then its button. */
const CHUNK_FAILED =
  words("chunk.failed").replace("{code}", "view_unavailable") + words("chunk.restart");

const LINE = "[data-pressable]";
const OPENS = `${LINE} button[aria-expanded]`;
const ACTION = `${LINE} button:not([aria-expanded])`;
/** Longer than the line's color transition. */
const SETTLED_MS = 400;

/** The line's fill once its color has settled. */
const fill = async (page) => {
  await page.waitForTimeout(SETTLED_MS);
  return page.evaluate(
    (selector) => getComputedStyle(document.querySelector(selector)).backgroundColor,
    LINE,
  );
};

/** The line's fill at rest, under the pointer, and held down, with the pointer on `button`. */
async function states(page, button) {
  await page.mouse.move(0, 0);
  const rest = await fill(page);
  await page.hover(button);
  const hovered = await fill(page);
  await page.mouse.down();
  const held = await fill(page);
  await page.mouse.up();
  return { rest, hovered, held };
}

/** The details' chunk as the harness build names it. */
const DETAIL_CHUNK = "**/assets/NoticeDetail-*.js";
/** The footer's chunk as the harness build names it. */
const FOOTER_CHUNK = "**/assets/FooterNotices-*.js";
/** Where the detail says its chunk could not load, and its "Restart". */
const FAILURE = '[data-place="inline"]';
/** Longer than a failed import and a load the mount would start after it. */
const QUIET_MS = 500;

/**
 * Opens the detail with its chunk's requests failing, and counts the requests and how many times
 * the failure line left the page once it showed.
 */
async function openFailing(page, requests) {
  await page.route(DETAIL_CHUNK, (route) => {
    requests.count += 1;
    return route.abort();
  });
  await page.evaluate((failure) => {
    globalThis.__failureLeft = 0;
    new MutationObserver((changes) => {
      for (const change of changes)
        for (const node of change.removedNodes)
          if (node instanceof Element && (node.matches(failure) || node.querySelector(failure)))
            globalThis.__failureLeft += 1;
    }).observe(document.getElementById("root"), { childList: true, subtree: true });
  }, FAILURE);
  await page.evaluate(() => globalThis.__layout.noticeDetail());
  await page.waitForTimeout(QUIET_MS);
}

/** The sidebar's footer, which holds the notices' place. */
const FOOTER = "[data-footer]";
/** Longer than a notice's dwell and the motion that follows it. */
const MOVED_MS = 2000;

/** The footer's height in every frame from `act` on, until its motion is over. */
async function footerHeights(page, act) {
  await page.evaluate(
    ({ footer, moved }) => {
      const heights = [];
      const start = performance.now();
      const read = (now) => {
        heights.push(document.querySelector(footer).getBoundingClientRect().height);
        if (now - start < moved) requestAnimationFrame(read);
        else globalThis.__heights = heights;
      };
      globalThis.__heights = null;
      requestAnimationFrame(read);
    },
    { footer: FOOTER, moved: MOVED_MS },
  );
  await page.evaluate(act);
  await page.waitForFunction(() => globalThis.__heights !== null);
  return page.evaluate(() => globalThis.__heights);
}

/** Fails unless the footer's space moved one way through sizes between none and the notice's. */
function assertMoves(heights, way, notice) {
  const sizes = way === "opens" ? heights : heights.toReversed();
  const full = sizes.at(-1);
  assert.ok(full > 0, `the notice ${notice} took no space`);
  assert.equal(sizes[0], 0, `the space of the notice ${notice} was never closed`);
  assert.ok(
    sizes.some((size) => size > 0 && size < full),
    `the space of the notice ${notice} jumped between 0 and ${full}`,
  );
  assert.ok(
    sizes.every((size, at) => at === 0 || size >= sizes[at - 1]),
    `the space of the notice ${notice} went back while it moved`,
  );
}

/** The checks; each opens the layout page itself. */
export const footerNoticeChecks = {
  "the footer notice line keeps its hover while held, and never shows its action's": async (
    page,
  ) => {
    await page.evaluate(() => globalThis.__layout.notice());
    const opens = await states(page, OPENS);
    assert.notEqual(opens.hovered, opens.rest, "the line shows no hover under the pointer");
    assert.equal(opens.held, opens.hovered, `held, the line leaves its hover for ${opens.held}`);
    const action = await states(page, ACTION);
    assert.equal(action.hovered, action.rest, `on Restart the line fills ${action.hovered}`);
    assert.equal(action.held, action.rest, `holding Restart fills the line ${action.held}`);
  },
  "a footer notice opens its space, whether its chunk or the notice came first, and closes it":
    async (page) => {
      await page.evaluate(() => globalThis.__layout.footer(true));
      const height = () =>
        page.evaluate(
          (footer) => document.querySelector(footer).getBoundingClientRect().height,
          FOOTER,
        );
      assert.equal(await height(), 0, "the footer takes space before its chunk is there");
      const waited = await footerHeights(page, () => globalThis.__layout.loadFooter());
      assertMoves(waited, "opens", "that waited for the chunk");
      const left = await footerHeights(page, () => globalThis.__layout.footerNotice(false));
      assertMoves(left, "closes", "that left");
      const came = await footerHeights(page, () => globalThis.__layout.footerNotice(true));
      assertMoves(came, "opens", "that came after the chunk");
      assert.equal(came.at(-1), waited.at(-1), "the same notice takes another space");
    },
  "a footer whose chunk could not load says so in the notices' place": async (page) => {
    await page.route(FOOTER_CHUNK, (route) => route.abort());
    await page.evaluate(() => globalThis.__layout.footer(false));
    await page.evaluate(() => globalThis.__layout.loadFooter());
    await page.waitForTimeout(QUIET_MS);
    const placed = await page.evaluate(
      ({ footer: place, failure }) => {
        const footer = document.querySelector(place);
        const line = footer.querySelector(failure);
        if (line === null) return null;
        const [outer, inner] = [footer, line].map((node) => node.getBoundingClientRect());
        return {
          text: line.textContent,
          inside:
            inner.left > outer.left && inner.right <= outer.right && inner.bottom < outer.bottom,
          cut: line.scrollWidth > line.clientWidth,
        };
      },
      { footer: FOOTER, failure: FAILURE },
    );
    assert.deepEqual(placed, {
      text: CHUNK_FAILED,
      inside: true,
      cut: false,
    });
  },
  "a footer notice's detail that could not load opens after Restart": async (page) => {
    const requests = { count: 0 };
    await openFailing(page, requests);
    assert.equal(requests.count, 1, "one press imported the details' chunk more than once");
    assert.equal(await page.locator(FAILURE).count(), 1, "the detail does not say it failed");
    const left = await page.evaluate(() => globalThis.__failureLeft);
    assert.equal(left, 0, `the failure line left the page ${left} times before Restart`);

    // A second press shows the failure again and asks for nothing: the process would refuse a
    // module it could not fetch without a request.
    await page.evaluate(() => globalThis.__layout.noticeDetail());
    await page.waitForTimeout(QUIET_MS);
    assert.equal(requests.count, 1, "a second press imported the details' chunk again");
    assert.equal(await page.locator(FAILURE).count(), 1, "a second press lost the failure line");

    await page.click(`${FAILURE} button`);
    await page.waitForFunction(() => globalThis.__restarted === true);
    // The relaunched window: a new process, whose requests reach the bundle.
    const relaunched = await page.context().browser().newPage();
    try {
      await relaunched.route(DETAIL_CHUNK, (route) => {
        requests.count += 1;
        return route.continue();
      });
      await relaunched.goto(page.url());
      await relaunched.waitForFunction(() => globalThis.__layout !== undefined);
      await relaunched.evaluate(() => globalThis.__layout.noticeDetail());
      assert.equal(await relaunched.locator(FAILURE).count(), 0, "the relaunched window failed");
      assert.equal(requests.count, 2, "the relaunched window did not import the chunk once");
      assert.match(
        await relaunched.textContent("#root"),
        /lervo knowledge store export/u,
        "the detail did not open",
      );
    } finally {
      await relaunched.close();
    }
  },
};
